"""A visit of the villa's presence automation, on the engine's side: its photo sheet on every card, the villa told what
VESTA did with it, and its siren request told as a line of its story.

⚠️ ONE VISIT, ONE STORY (owner, 2026-11-06, #125-P1 and #126-P1). The alert desk tells a visit as one alert
(desk.py visit_intake); what only the engine can do is here, each from what the desk's result says:

- the SHEET (result.sheet): one picture of the visit's photos (sheet.build), put in place of every copy's picture with
  its caption and buttons (editMessageMedia: an edit, no sound) — a copy that is a text message is sent again as a
  photo, once (Telegram cannot give a text message a picture);
- the TELL (result.tell_villa): the villa's own script, named by the villa's event, told the cards each chat shows now
  — never a script named here, never asked by the AI (rules/agent-code.md "The engine delivers what must be seen");
- the SIREN of a visit (siren.Request): its question on the visit's card in the owner's chats, the cameras
  that showed nothing lately snapped into the sheet instead of a message each, and "Siren offered to the Owner 18:35,
  expired on 18:50: nothing was done" a line of the visit's story (owner, 2026-11-06: six "Camera snapshot" messages and
  a separate request came beside the alert at 18:35);
- the BURST of a step (owner, 2026-11-15: the Presence Guard's "Burst, best picked"): its frames' one kept
  (photo_pick.Picker; none when nothing moved in them, owner 2026-11-19), the others deleted from the villa's media folder and the villa told, so the step has one photo
  everywhere — the sheet, "All photos", the tablet's card and the villa's record (Visits.kept);
- a step's photo kept ONCE with its camera's red mark (owner, 2026-12-13: "it would indeed be somehow redundant if same
  detection pictures can be saved 2 times"): the Kiosk keeps one picture per red mark of a camera's bar
  (agent-contract.json `cameraMarks`); the photo a visit keeps of that camera at that moment is put in its place under
  its name (camera_mark: a hard link, one file with two names), so the moment is stored once and shown the same on the
  bar and in the alert.
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import logging
import os
import shutil
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo
from typing import Awaitable, Callable

from vesta_shared import agreement, visit_state
from vesta_shared.limits import limit
from vesta_shared.press_words import press_answer
from vesta_shared.status_words import sep
from vesta_shared.result import CLEAR_REPLIES, SHEET, TELL_VILLA, WITHDRAW_SIREN
from vesta_shared.timeutil import clock, moment, moment_label

from . import background, sheet
from .script_user import plain_file, read_file

log = logging.getLogger("vesta.visit")

#: The story line a visit's siren request is told on (notice.Notices.observe)
SIREN_LINE = "siren"
#: The most photos one Telegram album holds (sendMediaGroup)
ALBUM = 10
#: How many visits' sheets are kept made (Visits.sheet): the ones being told now
SHEETS_KEPT = 8
#: The record's field the villa's tell script drops a step's other frames by (homeassistant/packages/vesta_visit.yaml)
DROPPED_PHOTOS = "dropped_photos"
#: How many bursts' choices are remembered (Visits.kept): a later step of the visit names its frames again
PICKS_KEPT = 200


def _lower(said: str) -> str:
    """A sentence carried on after a comma: its first letter small ("Refused on …" → "…, refused on …")."""
    return said[:1].lower() + said[1:]


def _save_snap(iid, cam: str, jpeg: bytes, at: datetime) -> str:
    """`jpeg`, a siren snapshot of visit `iid`'s camera `cam` taken `at`, saved in the villa's media folder
    (sheet.snaps_folder, made when missing) as vesta_snap_<iid>_<camera object id>_<YYYYmmdd_HHMMSS>.jpg, its time in
    UTC: its path. OSError when the folder cannot be written."""
    folder = sheet.snaps_folder()
    os.makedirs(folder, exist_ok=True)
    stamp = at.astimezone(timezone.utc).strftime("%Y%m%d_%H%M%S")
    path = os.path.join(folder, f"vesta_snap_{iid}_{str(cam).split('.', 1)[-1]}_{stamp}.jpg")
    with open(path, "wb") as f:
        f.write(jpeg)
    return path


def camera_mark(path, photo: dict, zone=timezone.utc) -> bool:
    """A visit's photo at `path` (`photo`: its camera and moment, as the villa's record names them) put in place of its
    camera's red-mark picture of that moment (agent-contract.json `cameraMarks`: <media>/<folder>/<camera object
    id>/<moment as `stamp`>.jpg): the ONE picture nearest the photo's moment, within `matchSeconds` — the same file
    under that name too (a hard link), so the moment is kept once and the villa's one retention deletes it once. A name
    is the villa's clock with no offset written (owner, 2026-12-13: "The +8 is confusing"): read in `zone`, the villa's. True
    when a picture was replaced; False, nothing touched, when there is none, the agreement says no folder, or a file is
    not where it must be. A step whose burst showed nothing has its camera's later look kept (Visits._look_again): that
    photo, which shows who moved, is the mark's picture.

    ⚠️ ONLY THERE: the photo a file of the villa's media folder, the picture replaced a plain file of the cameras' folder
    (never a link, whatever it leads to: sheet._inside follows links)."""
    marks = agreement.section("cameraMarks")
    folder, stamp, within = str(marks.get("folder") or ""), str(marks.get("stamp") or ""), marks.get("matchSeconds")
    cam, at, real = str(photo.get("camera") or ""), moment(photo.get("at")), sheet._inside(path, (sheet.MEDIA,))
    if not (folder and stamp and isinstance(within, (int, float)) and cam.startswith("camera.") and at and real):
        return False
    root = os.path.join(sheet.MEDIA, folder)
    where = os.path.join(root, cam.split(".", 1)[1])
    try:
        names = os.listdir(where)
    except OSError:
        return False
    near: list[tuple[float, str]] = []
    for name in names:
        try:
            taken = datetime.strptime(name.removesuffix(".jpg"), stamp) if name.endswith(".jpg") else None
        except ValueError:
            taken = None
        taken = taken.replace(tzinfo=zone) if taken is not None and taken.tzinfo is None else taken
        if taken is not None and abs((taken - at).total_seconds()) <= within:
            near.append((abs((taken - at).total_seconds()), os.path.join(where, name)))
    if not near:
        return False
    mark = min(near)[1]
    spare = f"{mark}.vesta"
    try:
        if os.path.islink(mark) or not sheet._inside(mark, (root,)) or os.path.samefile(mark, real):
            return False
        os.link(real, spare)
        os.replace(spare, mark)
        return True
    except OSError as e:
        log.info("A red mark's picture could not be replaced by the visit's photo (%s)", type(e).__name__)
        if os.path.lexists(spare):
            os.remove(spare)
        return False


def _drop_file(path) -> None:
    """The file at `path` deleted when it is one of the villa's media folder (sheet.MEDIA); anything else untouched."""
    real = sheet._inside(path, (sheet.MEDIA,))
    if real:
        try:
            os.remove(real)
        except OSError as e:
            log.info("An earlier snapshot could not be deleted (%s)", type(e).__name__)


def pick_wait_s() -> int:
    return limit("visit.photo_pick_wait_s", 4, unit="seconds", group="run", lo=0, hi=30,
                 says="How long a visit's message waits for the best of a step's burst of photos to be chosen.",
                 reached="The message goes with the step's last photo; the chosen one replaces it once known.", told="")


def look_again_s() -> int:
    return limit("visit.photo_look_again_s", 6, unit="seconds", group="run", lo=0, hi=30,
                 says="When none of a step's burst of photos shows anything moving, VESTA looks through that camera once "
                      "more this long after the step (a camera's picture lags a few seconds behind the movement).",
                 reached="The step keeps that later photo when it differs from the burst's first; otherwise none.", told="")


def look_again_within_s() -> int:
    return limit("visit.photo_look_again_within_s", 60, unit="seconds", group="run", lo=0, hi=600,
                 says="How recent a step must be for VESTA to look through its camera again when its photos showed "
                      "nothing moving.",
                 reached="An older step (VESTA was away when it came) keeps no photo.", told="")


def photos(state, iid) -> list[dict]:
    """Every photo of visit `iid` (the desk's last sheet and the cameras its siren snapped), in the visit's one order
    (visit_state.ordered: the strongest step's first, then the rest oldest first): Telegram's "All photos" and the
    tablet's card read this one list.

    ⚠️ TELEGRAM AND THE TABLET SHOW THE SAME PHOTOS (owner, 2026-11-08, #154 at 08:47): the siren's snapshots of Garden
    and Terrace and both patios were in Telegram's picture, and the tablet's card showed the villa's photos only."""
    return visit_state.ordered(list(state.visit_photos(iid).get("photos") or []) + state.visit_snaps(iid))


def _visit_of(a) -> int | None:
    """The incident of a visit's action (result.SHEET, TELL_VILLA, CLEAR_REPLIES, WITHDRAW_SIREN), None for another action."""
    if isinstance(a, dict) and a.get("action") in (SHEET, TELL_VILLA, CLEAR_REPLIES, WITHDRAW_SIREN) \
            and str(a.get("incident_id") or "").isdigit():
        return int(a["incident_id"])
    return None


class Run:
    """What one result does with its visits, in the order the villa and the chats need it (outcome.Outcome.carry_out
    asks it at each point, knowing nothing of sheets, snapshots or the villa's tell):

    1. `Visits.begin`: each step acknowledged to the villa, its photos kept and its sheet made, before any copy is drawn;
    2. `lines`: the story lines it adds (the "+N more photos" count), and `sheets`, the picture each copy sent carries;
    3. `after_siren`: the cameras the siren snapped in the picture of the copies drawn after;
    4. `act`: its actions carried out once every copy is drawn (the picture in place, the villa's full tell, a siren
       withdrawn).

    ⚠️ ONE ORDER, ONE PLACE (architecture review of 2026-11-10, card 3): these were four places of the 280-line
    carry_out, their order kept only by comments; a card sent again lost its picture (32e670e9) from one of them."""

    def __init__(self, visits: Visits | None = None):
        self.visits = visits
        self.lines: dict[int, list[dict]] = {}
        self.sheets: dict[int, tuple[bytes, str]] = {}
        self._tells: dict[int, Callable[[], Awaitable[bool]]] = {}

    async def after_siren(self, visit: int | None, asked: bool) -> None:
        """The siren's question was put on visit `visit` (`asked`): the cameras it snapped are in its picture now, the
        copies drawn after carry them (the card sent again with the question has them already)."""
        if self.visits is not None and asked and visit in self.sheets and (got := await self.visits.sheet(visit)):
            self.sheets[visit] = got

    async def act(self, n: int, a) -> bool:
        """Action `n` of the result (`a`), when it is a visit's: carried out; False for any other action."""
        iid = _visit_of(a)
        if iid is None or self.visits is None:
            return False
        if a["action"] == SHEET:
            if iid in self.sheets:
                await self.visits.picture(iid)
        elif a["action"] == TELL_VILLA:
            if n in self._tells:
                await self._tells[n]()
        elif a["action"] == CLEAR_REPLIES:
            await self.visits.clear_replies(iid, str(a.get("script") or ""), str(a.get("record") or ""),
                                            str(a.get("visit") or ""))
        else:
            await self.visits.withdraw(iid)
        return True


class Visits:
    def __init__(self, *, state, thread, notices, photo: Callable[[str], Awaitable], out_dir: str, timezone_name: str,
                 tell: Callable[[str, dict], Awaitable[bool]] | None = None,
                 keyboard: Callable[[int, int], dict | None] | None = None, name: Callable[[str], str] = str,
                 withdraw: Callable[[str], Awaitable[bool]] | None = None,
                 album: Callable[[int, list, int | None], Awaitable[list[int]]] | None = None,
                 pick: Callable[[list[str], str], Awaitable[int]] | None = None,
                 record: Callable[[str, str], Awaitable[dict | None]] | None = None):
        """`photo(camera)`: what a camera shows now ((base64, mime) or None, outcome.camera_photo); `tell(script, data)`:
        the villa's script run with `data` (actions.Actions.tell_villa), None: the villa is never told; `keyboard(iid,
        chat)`: the buttons a copy keeps (alert_buttons.AlertButtons); `name(camera)`: its name as the villa gives it;
        `pick(paths, how)`: the frame of a step's burst kept (photo_pick.Picker.choose), None: its last;
        `record(record, visit)`: what the villa's record holds of that visit now (alert_intake.AlertIntake.visit_record)."""
        self._record = record
        self.name = name
        self._album = album               # delivery.Delivery.album: photos as Telegram albums, a reply to a message
        self._withdraw = withdraw         # approvals.Approvals.withdraw: a waiting request withdrawn, every copy told
        self.state, self.thread, self.notices = state, thread, notices
        self.photo, self.out_dir, self.tz, self._tell, self.keyboard = photo, out_dir, timezone_name, tell, keyboard
        self._locks: dict[int, asyncio.Lock] = {}
        self._sheets: dict[int, tuple[str, tuple[bytes, str]]] = {}   # visit → (what it was made of, its sheet)
        self._pick = pick
        # (visit, burst) → the frame kept (its path), or the choice still running
        self._picked: dict[tuple[int, str], str | asyncio.Task] = {}
        # the photos already put in place of their camera's red-mark picture (camera_mark), newest last: each once
        self._marked: dict[str, None] = {}
        # (visit, burst) whose record a late choice already pointed at its kept frame (_choose): its picture redrawn
        self._moved: set[tuple[int, str]] = set()

    # ------------------------------------------------------------------ one result
    async def begin(self, res: dict, name: Callable[[int], str] = lambda iid: "") -> Run:
        """What result `res` does with its visits, begun (Run): each step acknowledged to the villa FIRST, before its
        sheet, any chat's message or the tablet — the villa waits for VESTA's answer a short while, then takes the visit
        back itself (step); then each visit's photos kept (its "All photos" button and its press read them) with the
        count its picture leaves out, and its sheet made once. `name(iid)`: the alert's "#125-P1"."""
        run = Run(self)
        actions = [a for a in res.get("actions") or []]
        told: dict[int, tuple[str, dict]] = {}          # visit → how the villa is told (its script, the visit named)
        for n, a in enumerate(actions):
            if (iid := _visit_of(a)) is not None and a["action"] == TELL_VILLA:
                f = dict(a.get("fields") or {})
                told[iid] = (str(a.get("script") or ""), {k: f[k] for k in ("record", "visit") if k in f})
                try:
                    run._tells[n] = await self.step(iid, str(a.get("script") or ""), dict(a.get("fields") or {}), name(iid))
                except Exception as e:  # noqa: BLE001 — the villa takes the visit back itself after its wait
                    log.warning("Incident #%s: its step could not be told to the villa (%s)", iid, type(e).__name__)
        for a in actions:
            if (iid := _visit_of(a)) is not None and a["action"] == SHEET:
                shown = int(a.get("shown") or 1)
                kept = await self.kept(iid, list(a.get("photos") or []), told.get(iid))
                # each final photo kept once with its camera's red mark (a burst still being chosen: once chosen, _choose)
                self._mark([p for p in kept if isinstance(p, dict) and not isinstance(
                    self._picked.get((int(iid), str(p.get("burst") or ""))), asyncio.Task)])
                self.state.set_visit_photos(iid, {"photos": visit_state.ordered(kept, shown), "button": a.get("button") or {},
                                                  "more": a.get("more") or {}, "shown": shown})
                if line := self.more_line(iid):
                    run.lines.setdefault(iid, []).append(line)
                if got := await self.sheet(iid):
                    run.sheets[iid] = got
        # ⚠️ A VISIT'S CARD SENT AGAIN KEEPS ITS PICTURE (owner's screenshot, 2026-11-08, live #154 at 09:35): a step
        # with no sheet of its own (a reminder, from the desk's tick) sent the card again as text, its photos lost
        for item in res.get("send") or []:
            iid_s = item.get("incident_id") if isinstance(item, dict) else None
            if str(iid_s or "").isdigit() and int(iid_s) not in run.sheets and (got := await self.sheet(int(iid_s))):
                run.sheets[int(iid_s)] = got
        return run

    # ------------------------------------------------------------------ a step's burst
    async def kept(self, iid: int, photos: list[dict], told: tuple[str, dict] | None = None) -> list[dict]:
        """`photos` (the desk's, the villa's record) with ONE frame per burst (a step's photos sharing `burst`), in the
        place of its first: the frame chosen (photo_pick.Picker; a frame whose file is gone, deleted at an earlier
        choice, is never one), waited for `pick_wait_s` at most — a choice still running keeps the last frame for now
        and puts the chosen one in place once known (`_late`). `told`: how the villa is told (its script, the visit
        named), so its record drops the frames deleted.

        ⚠️ ONE PHOTO PER STEP, EVERYWHERE (owner, 2026-11-15): the sheet, "All photos" and the tablet's card read the
        list kept here (photos), never the frames themselves."""
        groups: dict[str, list[dict]] = {}
        for p in photos:
            if isinstance(p, dict) and p.get("burst"):
                groups.setdefault(str(p["burst"]), []).append(p)
        if not groups:
            return photos
        chosen: dict[str, dict] = {}
        running: dict[str, tuple[asyncio.Task, list[dict]]] = {}
        for key, frames in groups.items():
            frames = sorted(frames, key=lambda f: int(f.get("frame") or 0))
            live = [f for f in frames if sheet._inside(f.get("path"), (sheet.MEDIA,))] or frames[-1:]
            got = self._picked.get((int(iid), key))
            if got == "":
                chosen[key] = None                        # nothing moved: the step has no photo
            elif isinstance(got, str):
                chosen[key] = next((f for f in frames if f.get("path") == got), live[-1])
            elif isinstance(got, asyncio.Task) or len(live) < 2:
                chosen[key] = live[-1]
            else:
                # its files' steps finish before a stop (background.py)
                task = background.run(self._choose(int(iid), key, live, [f.get("path") for f in frames], told),
                                      "photo choice", finish=True)
                self._picked[(int(iid), key)] = task
                running[key] = (task, live)
        if running:
            done, _ = await asyncio.wait([t for t, _ in running.values()], timeout=pick_wait_s())
            for key, (task, live) in running.items():
                if task in done:
                    chosen[key] = None if task.result() == "" else \
                        next((f for f in live if f.get("path") == task.result()), live[-1])
                else:
                    chosen[key] = live[-1]
                    task.add_done_callback(lambda t, key=key: self._then(int(iid), key, t))
        out, placed = [], set()
        for p in photos:
            key = str(p.get("burst") or "") if isinstance(p, dict) else ""
            if not key:
                out.append(p)
            elif key not in placed:
                placed.add(key)
                if chosen[key] is not None:
                    out.append(chosen[key])
        return out

    async def _choose(self, iid: int, key: str, live: list[dict], every: list[str], told) -> str:
        """The frame of burst `key` kept (its path), the others deleted from the villa's media folder — only there, a
        file already gone no error — and the villa told to drop them all (`every`: the burst's frames as its record
        names them). The last frame, nothing deleted, when no choice could be made; "" and every frame deleted when
        nothing moved in them (photo_pick.NOTHING).

        ⚠️ THE RECORD MOVES BEFORE A FRAME GOES (architecture review, 2026-12-14, item 3): a choice later than
        `pick_wait_s` deleted the frame the visit's record still showed before `_late` put the kept one in place — a stop
        between the two left the sheet and "All photos" pointing at a deleted file. The record points at the kept frame
        first (`_repoint`), then the others are deleted."""
        from .photo_pick import NOTHING
        paths = [str(f.get("path")) for f in live]
        try:
            i = await self._pick(paths, str(live[0].get("pick") or "")) if self._pick is not None else len(paths) - 1
            keep = "" if i == NOTHING else paths[i if 0 <= i < len(paths) else -1]
            if keep == "" and await self._look_again(iid, live):
                keep = paths[-1]
        except Exception:  # noqa: BLE001 — the last frame stays, every frame kept
            log.exception("Incident #%s: the best photo of a step could not be chosen", iid)
            self._picked[(iid, key)] = paths[-1]
            return paths[-1]
        if self._repoint(iid, key, keep):
            self._moved.add((iid, key))
        gone = []
        for p in paths:
            real = sheet._inside(p, (sheet.MEDIA,))
            if p == keep or not real:
                continue
            try:
                os.remove(real)
                gone.append(p)
            except FileNotFoundError:
                pass
            except OSError as e:
                log.warning("Incident #%s: a photo of a step could not be deleted (%s)", iid, type(e).__name__)
        log.info("Incident #%s: of %d photos of one step, %s kept, %d deleted", iid, len(paths),
                 os.path.basename(keep) if keep else "none (nothing moved)", len(gone))
        if keep:
            self._mark([{**next((f for f in live if f.get("path") == keep), live[-1]), "path": keep}])
        self._picked[(iid, key)] = keep
        for old in [k for k, v in self._picked.items() if isinstance(v, str)][:-PICKS_KEPT]:
            self._picked.pop(old, None)
        if told and told[1]:
            await self._told(iid, told[0], {**told[1], DROPPED_PHOTOS: [p for p in every if p != keep]}, cards=False)
        return keep

    def _mark(self, photos: list[dict]) -> None:
        """Each photo not yet done put in place of its camera's red-mark picture of its moment (camera_mark), in the
        background: never in the alert's way — a card, a step's choice and the villa's tell never wait on it, and what
        goes wrong there is said in the log only. A photo is remembered once its picture is replaced: one whose picture
        was not there yet (a slow camera) is looked at again with the visit's next step."""
        todo = [p for p in photos if str(p.get("path") or "") and str(p.get("path")) not in self._marked]
        if todo:
            background.run(self._mark_now(todo), "red mark", finish=True)

    async def _mark_now(self, photos: list[dict]) -> None:
        for p in photos:
            path = str(p.get("path"))
            try:
                if not await asyncio.to_thread(camera_mark, path, p, ZoneInfo(self.tz)):
                    continue
            except Exception:  # noqa: BLE001 — a red mark keeps its own picture; the visit is untouched
                log.exception("A red mark's picture could not be replaced by the visit's photo")
                continue
            self._marked[path] = None
            for old in list(self._marked)[:-PICKS_KEPT]:
                self._marked.pop(old, None)
            log.info("%s: its red mark's picture is the visit's photo %s", p.get("camera"), os.path.basename(path))

    async def _look_again(self, iid: int, live: list[dict]) -> bool:
        """A burst in which nothing moved (`live`, its frames): what its camera shows `look_again_s` after the step,
        written over its last frame when it differs from the first (photo_pick.moved): True then, the step's photo
        taken at its own moment after all. False, nothing written, for a step older than `look_again_within_s`, a
        camera that gives no picture or a scene still unchanged.

        ⚠️ THE CAMERA LAGS BEHIND THE STEP (owner, 2026-11-20, #204): the Living Room's burst at 12:08:54 came before its
        picture caught up with the person the motion sensor saw, nothing moved in it, and the step kept no photo; the
        card showed only the Living Room's photo of 12:08:25 (the lock's, an empty room). A photo of nothing is still
        never kept: the later picture must differ from the burst's first."""
        from .photo_pick import moved
        cam, at = str(live[-1].get("camera") or ""), moment(live[-1].get("at"))
        first, last = sheet._inside(live[0].get("path"), (sheet.MEDIA,)), sheet._inside(live[-1].get("path"), (sheet.MEDIA,))
        if not cam.startswith("camera.") or at is None or not first or not last or first == last:
            return False
        wait = (at + timedelta(seconds=look_again_s()) - datetime.now(timezone.utc)).total_seconds()
        if datetime.now(timezone.utc) - at > timedelta(seconds=look_again_within_s()):
            return False
        if wait > 0:
            await asyncio.sleep(wait)
        try:
            got = await self.photo(cam)
        except Exception as e:  # noqa: BLE001 — the step keeps no photo, as decided
            log.info("Camera %s gave no picture (%s)", cam, type(e).__name__)
            return False
        if not got:
            return False
        later = f"{last}.later"
        try:
            await asyncio.to_thread(Path(later).write_bytes, base64.b64decode(got[0]))
            if not await asyncio.to_thread(moved, [first, later]):
                return False
            os.replace(later, last)
        except OSError as e:
            log.warning("Incident #%s: a step's later photo could not be saved (%s)", iid, type(e).__name__)
            return False
        finally:
            if os.path.exists(later):
                _drop_file(later)
        log.info("Incident #%s: nothing moved in a step's burst; %s showed it %ss after the step", iid, cam,
                 look_again_s())
        return True

    def _then(self, iid: int, key: str, task: asyncio.Task) -> None:
        """A choice that came after the message went (`kept`): the chosen frame in place."""
        if task.cancelled() or task.exception() is not None:
            return
        background.run(self._late(iid, key, task.result()), "photo late", finish=True)

    def _repoint(self, iid: int, key: str, keep: str) -> bool:
        """The visit's record shows burst `key`'s chosen frame (`keep`; "": no photo for that step) where it showed
        another — True when it changed."""
        rec = self.state.visit_photos(iid)
        mine = [isinstance(p, dict) and str(p.get("burst") or "") == key for p in rec.get("photos") or []]
        photos = [p for p, m in zip(rec.get("photos") or [], mine) if not m] if keep == "" else \
            [{**p, "path": keep} if m else p for p, m in zip(rec.get("photos") or [], mine)]
        if photos == list(rec.get("photos") or []):
            return False
        self.state.set_visit_photos(iid, {**rec, "photos": visit_state.ordered(photos, int(rec.get("shown") or 1))})
        return True

    async def _late(self, iid: int, key: str, keep: str) -> None:
        """Burst `key`'s chosen frame (`keep`) in the place of the one shown: the visit's photos (moved already by
        `_choose`, before any frame went), every copy's picture and the tablet's card."""
        try:
            moved = self._repoint(iid, key, keep) or (iid, key) in self._moved
            self._moved.discard((iid, key))
            if not moved:
                return
            await self.picture(iid)
            if hasattr(self.thread, "retell"):
                self.thread.retell(iid)
        except Exception:  # noqa: BLE001 — the step keeps the photo it shows
            log.exception("Incident #%s: the chosen photo of a step could not be put in place", iid)

    # ------------------------------------------------------------------ the sheet
    async def sheet(self, iid: int) -> tuple[bytes, str] | None:
        """Visit `iid`'s sheet as its record stands (the desk's last photos, the strongest first, and the cameras its
        siren snapped): (jpeg, fingerprint), None when it has no photo or none can be read. Made once for what it is
        made of: every send, edit and re-send of one result carries the same picture; a new photo makes it anew.

        ⚠️ ONE PICTURE BUILDER (architecture review of 2026-11-09, card 3): the sheet was made in five places, each with
        its own try and fingerprint, and the escalation re-sent as text without its picture came from one forgotten."""
        rec, snaps = self.state.visit_photos(iid), self.state.visit_snaps(iid)
        taken, shown = list(rec.get("photos") or []), int(rec.get("shown") or 1)
        if not taken and not snaps:
            return None
        made_of = json.dumps([taken, shown, snaps], sort_keys=True, default=str)
        kept = self._sheets.get(int(iid))
        if kept and kept[0] == made_of:
            return kept[1]
        try:
            jpeg = await asyncio.to_thread(sheet.build, visit_state.ordered(taken + snaps, shown), shown, self.tz)
        except Exception:  # noqa: BLE001 — the card goes without its sheet, never not at all
            log.exception("Incident #%s: its photo sheet could not be made", iid)
            return None
        if not jpeg:
            return None
        self._sheets.pop(int(iid), None)
        self._sheets[int(iid)] = (made_of, (jpeg, hashlib.sha1(jpeg).hexdigest()))
        while len(self._sheets) > SHEETS_KEPT:
            self._sheets.pop(next(iter(self._sheets)))
        return self._sheets[int(iid)][1]

    def more_line(self, iid: int) -> dict | None:
        """The Status's last line of visit `iid` when its picture leaves photos out ("+2 more photos in VESTA",
        result.seen with `last`), None when it shows them all or the desk gave no words for it (result.sheet `more`).

        ⚠️ COUNTED WHERE EVERY PHOTO IS KNOWN (architecture review of 2026-11-10, card 1): the desk counted the villa's
        photos only, before the siren snapped its cameras; the snapshots, the newest, pushed villa photos off the
        picture and the line said nothing of them."""
        rec = self.state.visit_photos(iid)
        words = rec.get("more") or {}
        n = visit_state.off_sheet(visit_state.ordered(list(rec.get("photos") or []) + self.state.visit_snaps(iid),
                                                      int(rec.get("shown") or 1)))
        if not n or not words.get("label"):
            return None
        return {"incident_id": int(iid), "key": "photos", "note": str(words["label"]).replace("{n}", str(n)),
                "note_in": {k: str(t).replace("{n}", str(n)) for k, t in (words.get("labels") or {}).items()},
                "last": True}

    async def picture(self, iid: int) -> int:
        """The visit's sheet (`sheet`) on every copy of incident `iid` that does not carry it yet (a copy this result
        just sent with it does). How many copies show it now."""
        got = await self.sheet(iid)
        if not got:
            return 0
        return await self.thread.picture(iid, got, (lambda c: self.keyboard(iid, c)) if self.keyboard else None)

    # ------------------------------------------------------------------ every photo, on ask
    def every_photo(self, iid: int) -> list[dict]:
        """Every photo of visit `iid`, in the visit's one order (photos)."""
        return photos(self.state, iid)

    async def album(self, p) -> None:
        """"All photos" pressed (`p`, press.Press: button_data.PHOTOS) under a visit's card: every photo of the visit,
        whole, each captioned with its camera and its time ("Parking · 11:57"), oldest first, as replies to the card
        pressed in the chat pressed alone — Telegram albums of up to 10 (sendMediaGroup's most). Pressed again, the
        visit's photos as they are then: nothing is remembered of the first press."""
        iid = p.parts[0]
        if not iid.isdigit() or p.place != "telegram" or self._album is None:
            return await p.toast(press_answer("unknown", p.lang))
        # ⚠️ ONLY IN A CHAT THAT WAS SENT THIS VISIT (security audit 2026-12-25, A1-4): a Telegram client can press any
        # button data on any message of the Agent's, so "p:<number>" pressed in a facility manager's chat sent every
        # photo of a visit only the owner was sent. The alert buttons' own rule (alert_buttons.AlertButtons.press): the
        # chat's copy of this visit was sent with its buttons (State.alert_skill), else "This button belongs to another
        # chat."
        if not self.state.alert_skill(iid, p.chat):
            self.state.log("press_refused", {"incident": iid, "by": p.presser, "reason": "its photos: not sent to this chat"})
            return await p.toast(press_answer("other_chat", p.lang))
        got = []
        for ph in self.every_photo(int(iid)):
            path = sheet._inside(ph.get("path"), (sheet.MEDIA,))
            if not path or os.path.getsize(path) > sheet.photo_bytes():
                continue
            with open(path, "rb") as f:
                jpeg = f.read()
            try:
                when = clock(datetime.fromisoformat(str(ph.get("at"))), self.tz, days=False)
            except (TypeError, ValueError):
                when = ""
            got.append((jpeg, " · ".join(t for t in (str(ph.get("label") or ""), when) if t)))
        if not got:
            return await p.toast(press_answer("no_photo", p.lang))
        await p.toast(press_answer("photos", p.lang, n=len(got)) if len(got) > 1 else press_answer("photo", p.lang))
        for i in range(0, len(got), ALBUM):
            try:
                await self._album(p.chat, got[i:i + ALBUM], p.mid)
            except Exception as e:  # noqa: BLE001 — the photos already sent stay; the card is untouched
                log.warning("Incident #%s: its photos could not be sent (%s)", iid, type(e).__name__)
                return

    # ------------------------------------------------------------------ the villa told
    async def step(self, iid: int, script: str, fields: dict, name: str = "") -> Callable[[], Awaitable[bool]]:
        """One step of visit `iid` told to the villa (its `script` run with `fields`; `name`, the alert's "#125-P1"):
        acknowledged NOW, the full tell — with the cards each chat shows — returned, to run once they are drawn.

        ⚠️ THE STEP ACKNOWLEDGED FIRST (owner, 2026-11-08, live #154 at 09:14): VESTA had the step at 09:14:52 and told the
        villa at 09:16:09, after the sheet, every chat's edit and the tablet — 77s, past the villa's 60s wait for VESTA's
        answer: the villa took the visit back and posted its own reply photo, a message that rang, then VESTA took over
        again. ⚠️ ONE CALL, ITS ORDER HERE (architecture review 2026-11-09, card 5): the acknowledgement and the tell were
        two calls in the caller's order; the tell is now only what this returns. A step with nothing to acknowledge
        (no `ack_seq`: an answer, a reminder) is told in full alone."""
        if "ack_seq" in fields:
            keep = ("record", "visit", "owner", "number", "ack_seq")
            await self._told(iid, script, {k: fields[k] for k in keep if k in fields}, name, cards=False)

        async def cards() -> bool:
            return await self._told(iid, script, fields, name)
        return cards

    async def clear_replies(self, iid: int, script: str, record: str, visit: str) -> None:
        """Visit `iid` is over: the villa's replies its record lists NOW deleted, the villa told which went. ⚠️ THE RECORD
        READ NOW (owner, 2026-12-23, #348): the villa's reminder is recorded with no event to VESTA, so what the last
        step said never names it. Unread, or none left: nothing is touched, the villa told nothing."""
        held = await self._record(record, visit) if self._record is not None else None
        if drop := visit_state.replies(held):
            await self._told(iid, script, {"record": record, "visit": visit, "drop": drop})

    async def _told(self, iid: int, script: str, fields: dict, name: str = "", cards: bool = True) -> bool:
        """The villa's `script` run with `fields`, the cards each chat shows of incident `iid` now (`messages`) and the
        alert's name (`name`, "#125-P1"). `fields["drop"]`: the villa's replies ([chat, message id]) VESTA removes now it
        holds the visit — its one card tells it all (owner, 2026-11-06, #129: "Deleted message" and the villa's "TEST:
        Test door opened at 22:55." stayed under VESTA's card); the villa is told which went (`dropped`). False when
        there is no way to tell it or it refused (the villa then takes the visit back itself after its own wait: never
        in the critical path).

        ⚠️ ONE TELL AT A TIME PER VISIT, ITS CARDS READ WHEN IT GOES (owner's drill #127, 22:42:02): the lock's and the
        relock's results told the villa within the same second, each with the cards it had read earlier — the relock's
        step was taken back by the older one, the villa thought VESTA silent and took the visit back a minute later.

        `cards` False: the step acknowledged alone, before any card is drawn (step) — no card named, none dropped."""
        if self._tell is None or not str(script).startswith("script."):
            return False
        fields = dict(fields)
        drop = fields.pop("drop", None) or []
        async with self._locks.setdefault(int(iid), asyncio.Lock()):
            dropped = []
            for pair in drop:
                try:
                    chat, mid = int(pair[0]), int(pair[1])
                except (TypeError, ValueError, IndexError):
                    continue
                if self.thread.delete is not None and await self.thread.delete(chat, mid):
                    dropped.append(mid)
            shown = [{"chat_id": int(c), "message_id": m, "role": "card"} for c, m in self.thread.cards(iid)] if cards else []
            data = {**{k: v for k, v in fields.items() if v is not None}, **({"messages": shown} if cards else {}),
                    **({"name": name} if name else {}), **({"dropped": dropped} if dropped else {})}
            try:
                return bool(await self._tell(script, data))
            except Exception as e:  # noqa: BLE001 — the villa keeps the visit itself
                log.warning("Incident #%s: the villa could not be told of its visit (%s)", iid, type(e).__name__)
                return False

    # ------------------------------------------------------------------ the siren of a visit
    def card(self, iid: int, chat: int) -> int | None:
        """The message id of the visit's card in `chat` (its question is a reply to it), None when it has none there."""
        return self.thread.card(iid, chat)

    async def snap(self, iid: int, cameras) -> int:
        """What each of `cameras` shows now, kept as a photo of the visit (its sheet carries it, the tablet's card too):
        how many.

        ⚠️ A VISIT PHOTO LIKE THE VILLA'S (owner, 2026-11-15, live #181): kept in the Agent's own folder, the Kiosk could
        not read a snapshot and was sent the picture itself, and two were left off the tablet's card as too large. Each
        is saved in the villa's media folder (sheet.snaps_folder: /media/vesta), named
        vesta_snap_<visit>_<camera object id>_<YYYYmmdd_HHMMSS, UTC>.jpg: the Kiosk copies it by path, the villa's
        nightly retention removes it like the villa's photos. A camera snapped again within the visit replaces its
        earlier file, which is deleted (only under /media): nothing is left over."""
        kept = self.state.visit_snaps(iid)
        n = 0
        for cam in cameras or []:
            try:
                got = await self.photo(cam)
            except Exception as e:  # noqa: BLE001 — that camera gives no tile
                log.info("Camera %s gave no picture (%s)", cam, type(e).__name__)
                continue
            if not got:
                continue
            now = datetime.now(timezone.utc)
            try:
                path = await asyncio.to_thread(_save_snap, iid, cam, base64.b64decode(got[0]), now)
            except OSError as e:
                log.warning("Incident #%s: the snapshot of %s could not be saved in the media folder (%s)", iid, cam,
                            type(e).__name__)
                continue
            for k in kept:
                if k.get("camera") == cam and k.get("path") != path:
                    _drop_file(k.get("path"))
            kept = [k for k in kept if k.get("camera") != cam] + [{"path": path, "label": self.name(cam),
                                                                  "at": now.isoformat(), "camera": cam}]
            n += 1
        self.state.set_visit_snaps(iid, kept)
        if n and (line := self.more_line(iid)):
            self.notices.observe(iid, [line])           # every copy drawn with it by the question that follows (offered)
        return n

    def move_old_snaps(self) -> dict:
        """At start: the siren snapshots an Agent before 0.12.518 kept in its own folder (out_dir/visits/<visit>/
        <camera>.jpg, flagged "own") moved into the villa's media folder under their new name (snap), each record's path
        changed and its flag dropped; an entry whose file is gone is dropped. Then the old folder is deleted whole: no
        photo is left in the app's own folder. Idempotent: run again, nothing is left to move. ⚠️ NEVER A PHOTO LOST:
        when the media folder cannot be written, the old files and records stay as they are (tried again at the next
        start). {"moved": n, "dropped": n, "kept_back": n}."""
        old = os.path.join(self.out_dir, "visits")
        out = {"moved": 0, "dropped": 0, "kept_back": 0}
        root = os.path.realpath(old) + os.sep
        for key, raw in self.state.kv_prefix("visitsnaps:").items():
            iid = key.split(":", 1)[1]
            try:
                snaps = json.loads(raw or "[]")
            except ValueError:
                continue
            changed, now = False, []
            for k in snaps:
                if not isinstance(k, dict):
                    changed = True
                    continue
                path = str(k.get("path") or "")
                if not os.path.realpath(path).startswith(root):
                    if "own" in k:
                        k = {f: v for f, v in k.items() if f != "own"}
                        changed = True
                    now.append(k)
                    continue
                if not plain_file(path):                 # gone, or a link a script left in its place: not a photo
                    out["dropped"] += 1
                    changed = True
                    continue
                try:
                    at = datetime.fromisoformat(str(k.get("at")))
                except (TypeError, ValueError):
                    at = datetime.fromtimestamp(os.path.getmtime(path), timezone.utc)
                cam = str(k.get("camera") or os.path.splitext(os.path.basename(path))[0])
                try:
                    new = _save_snap(iid, cam, read_file(path), at)    # of the out folder: never through a link
                    os.remove(path)
                except OSError as e:
                    log.warning("Incident #%s: an earlier snapshot could not be moved into the media folder (%s): "
                                "kept where it is", iid, type(e).__name__)
                    out["kept_back"] += 1
                    now.append(k)
                    continue
                now.append({**{f: v for f, v in k.items() if f != "own"}, "path": new})
                out["moved"] += 1
                changed = True
            if changed:
                self.state.set_visit_snaps(iid, now)
        if not out["kept_back"] and os.path.isdir(old):
            shutil.rmtree(old, ignore_errors=True)
            log.info("Visit snapshots: the Agent's own folder of them removed (%s moved into the media folder, %s "
                     "whose file was gone dropped)", out["moved"], out["dropped"])
        elif out["kept_back"]:
            log.warning("Visit snapshots: %s could not be moved into the media folder; the Agent's own folder of them "
                        "kept (tried again at the next start)", out["kept_back"])
        return out

    async def offered(self, iid: int, aid: str, said: str, said_in: dict | None = None, *, chats=(),
                      buttons: dict | None = None, waiting: str = "", waiting_in: dict | None = None) -> int:
        """Approval request `aid` (the siren's) asked within visit `iid`, ON the visit's card in each of `chats` (the
        owner's): "Siren offered to the Owner at 18:35: waiting for your answer" a line of its story, told again once the
        request is decided (decided), and its two buttons (`buttons`: {"y"|"n": {label, labels}}, the desk's words) at the
        end of its line of buttons (alert_buttons.AlertButtons) while it waits. The question rings: the card sent again there — a
        chat where this result just put the card (IncidentThread.shown_now) has it edited quietly instead, and an owner
        chat without the card gets the card first, with the question on it. How many owner chats show it.

        ⚠️ THE QUESTION ON THE ALERT ITSELF, NEVER A MESSAGE OF ITS OWN (owner, 2026-11-08, visit #154 at 08:47: the
        card rang, then a separate "Approval request … Turn on Siren Alarm switch?" replying to it rang, then the
        reminder rang)."""
        # ⚠️ THE WHOLE MOMENT, SHORTENED WHEN DRAWN (owner, 2026-11-07; architecture review 2026-12-14): its bare clock
        # read "Siren offered to the Owner 00:05" under a visit of 13/12 23:55 — status_moments writes it by the alert's day
        hm = moment_label(datetime.now(timezone.utc), self.tz)
        said, said_in = said.replace("{time}", hm), {k: t.replace("{time}", hm) for k, t in (said_in or {}).items()}
        on_card = [int(c) for c in chats]
        self.state.set_visit_siren(aid, {"incident": int(iid), "said": said, "said_in": said_in,
                                         "chats": on_card, "buttons": buttons or {}})
        tail = f": {waiting}" if waiting else ""
        tail_in = {k: f": {t}" for k, t in (waiting_in or {}).items()} if tail else {}
        again = [c for c in on_card if not self.thread.shown_now(iid, c)]
        # an owner chat without the card: a copy still answering is its card there (its skill's buttons with it)
        like = next(iter(self.thread.answering(iid)), None)
        lacking = {c: like for c in again if self.card(iid, c) is None and like is not None}
        for c in lacking:
            if (skill := self.state.alert_skill(iid, like)) and not self.state.alert_skill(iid, c):
                self.state.set_alert_skill(iid, c, skill)
        heads = await self._line(iid, said, said_in, tail, tail_in, rekey=True, skip=again, like=lacking)
        got = await self.sheet(iid) if again else None
        missed = []
        for chat in again:
            if not await self.thread.resend(iid, chat, got, (lambda c: self.keyboard(iid, c)) if self.keyboard
                                            else None, head=heads.get(chat), like=lacking.get(chat)):
                missed.append(chat)
        if missed:
            # not sent again (Telegram refused it): the card it holds carries the question all the same, quietly
            await self.thread.reheaded(iid, {c: h for c, h in heads.items() if c in missed and self.card(iid, c)},
                                       keyboard=(lambda c: self.keyboard(iid, c)) if self.keyboard else None)
        return sum(1 for c in on_card if self.thread.received(iid, c))     # a card owed there is on its way

    def siren(self, iid: int | str, chat: int) -> dict | None:
        """The siren's question waiting on visit `iid`'s card in `chat` — {id: the approval's, buttons: the desk's
        words} — None when none waits there (decided, expired, withdrawn, or asked in another chat: a facility
        manager's copy and the tablet never carry it)."""
        now = datetime.now(timezone.utc)
        for ap in self.state.approvals_in("pending"):
            v = self.state.visit_siren(ap["id"]) or {}
            if str(v.get("incident")) == str(iid) and int(chat) in [int(c) for c in v.get("chats") or []] \
                    and datetime.fromisoformat(ap["expires_at"]) > now:
                return {"id": ap["id"], "buttons": v.get("buttons") or {}}
        return None

    def asked_in(self, aid: str) -> list[int] | None:
        """The chats whose visit card carries request `aid`'s buttons (offered); None for a request that is no visit's
        (a message of its own: approvals.Approvals.ask)."""
        v = self.state.visit_siren(aid)
        return [int(c) for c in v["chats"]] if v and v.get("chats") else None

    async def decided(self, aid: str, ap: dict | None) -> None:
        """Approval request `aid` decided, expired or withdrawn (`ap`, its record): its visit's siren line says how
        ("…, expired on 18:50: nothing was done")."""
        v = self.state.visit_siren(aid)
        if not v or not ap or ap.get("status") == "pending":
            return
        from .approvals import note, note_in
        at = datetime.fromisoformat(ap["decided_at"]) if ap.get("decided_at") else datetime.now(timezone.utc)
        when, by = moment_label(at, self.tz), ap.get("decided_name") or ""
        how = note(ap["status"], by, time=when)
        if not how:
            return
        # ⚠️ ONE LANGUAGE A LINE (owner, 2026-10-23; architecture review 2026-12-14): the English outcome was put after
        # every language's question — "Sirène proposée au propriétaire 18:35, refused on 18:50 (JM)". Each language
        # reads its own outcome (press_words.OUTCOMES); one without it reads the whole line in English
        hows = note_in(ap["status"], by, time=when)
        said_in = {k: t for k, t in (v.get("said_in") or {}).items() if k in hows}
        # its buttons go with the wait (alert_buttons.AlertButtons reads the request, no longer pending)
        await self._line(int(v["incident"]), v["said"], said_in, f", {_lower(how)}",
                         {k: f"{sep(k)}{_lower(hows[k])}" for k in said_in}, rekey=bool(v.get("chats")))
        if ap["status"] not in ("approved", "moving"):
            self.state.set_visit_siren(aid, None)

    async def withdraw(self, iid: int) -> int:
        """The siren's question of visit `iid`, still waiting, withdrawn (a resident came home): how many."""
        n = 0
        for ap in self.state.approvals_in("pending"):
            v = self.state.visit_siren(ap["id"])
            if v and int(v.get("incident") or 0) == int(iid) and self._withdraw is not None and await self._withdraw(ap["id"]):
                n += 1
        return n

    async def _line(self, iid: int, said: str, said_in: dict, tail: str = "", tail_in: dict | None = None,
                    rekey: bool = False, skip=(), like: dict | None = None) -> dict:
        """The siren's line of visit `iid`'s story, `tail` after it (its other languages' in `tail_in`, else `tail`),
        every copy but those in `skip` edited; `rekey`: their buttons drawn again (the siren's buttons come or go).
        Returns each chat's heading — `like` ({chat: chat}): a chat about to get another's copy, headed as it."""
        heads = self.notices.observe(iid, [{"key": SIREN_LINE, "note": said + tail,
                                            "note_in": {k: t + (tail_in or {}).get(k, tail) for k, t in said_in.items()}}],
                                     **({"like": like} if like else {}))
        await self.thread.reheaded(iid, {c: h for c, h in heads.items() if c not in set(skip)},
                                   keyboard=(lambda c: self.keyboard(iid, c)) if rekey and self.keyboard else None)
        return heads
