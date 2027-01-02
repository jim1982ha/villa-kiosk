"""The "Status:" section of an alert card in each chat's language: the engine's own fixed words — the label, every
step line (message_format.STEPS), "6th time in 7 days", "(to: FM)", "Cleared on …", "Done on … by JM", the bottom
line's "New alert" / "Still open" — written in every language the People list offers (vesta_agent.policy.LANGUAGES).

⚠️ EACH CHAT READS ITS OWN LANGUAGE (owner, 2026-10-23: "make the Status section of each chat's copy of an alert
follow that chat's language"). Each chat already had its own copy of a card (notice.py "EACH CHAT ITS OWN STEPS"); its
Status lines were English whatever the People list said. FIXED words, never the AI: a card is redrawn at every step,
for every chat, and must never cost a call or wait on one.

⚠️ ENGLISH IS message_format's (one wording): every function here hands English to message_format, unchanged, so a
change of the owner's English wording is made there once and no English card changes with this table. Device names,
people's names, dates, times and numbers are written as they are in every language.

⚠️ A SKILL'S OWN WORDS ARE THE SKILL'S (skills before code): what the alert desk says after a step ("No answer after
15 min", "it is no longer reported") is translated in the desk's own words.yaml; the desk sends them as `status_in`
({language: text}) beside its English `status`, and the engine picks the chat's (`pick`). Only the engine's frame of
those lines — the step, "Cleared on …", "(to: …)" — is written here, for the desk and the engine alike.
"""
from __future__ import annotations

import re

from . import message_format as mf
from . import skill_words
from .timeutil import lasting, status_moments

#: Every language written here, English first: the People list's menu (vesta_agent.policy.LANGUAGES; a test holds the
#: two equal). A chat in any other language reads English.
LANGS = ("en", "fr", "id", "de", "es", "it", "nl", "zh", "ja", "ko")


def _ordinal_en(n: int) -> str:
    """2nd, 3rd, 11th, 22nd."""
    return f"{n}{'th' if 10 <= n % 100 <= 20 else {1: 'st', 2: 'nd', 3: 'rd'}.get(n % 10, 'th')}"


#: Each language's words. `to`: whom a line names, at its end; `line`: a step's line where its STEPS entry has none of
#: its own; `steps`: what each step sent is called ({sent}), and the lines of the steps that read differently (`new`,
#: `back`); `times`: how many times this week, after the moment; `repeats`: how often a step came in a row, after the
#: moment (message_format.REPEATS); `acted`: "<what> on <when>" (message_format.acted), `by`: then who did it
#: (message_format.BY); `recipients`, `and`: whom a shared message is to, on its last line (`with_recipients`);
#: `since`: since when a lasting repeat's problem lasts, after its count (message_format.SINCE);
#: `colon` / `stop`: what goes before a tail and at a sentence's end; `sep`: between a step and the desk's words;
#: `units`: s, min, h, d as timeutil.lasting writes them (each joined to its number), `tight` when the parts go unspaced.
#: `resent`: a visit's card sent again, on its step's line (message_format.RESENT); `on`: the words before a moment that
#: is a day and one that is a time alone (message_format.ON; none where a moment takes no word before it).
#: `in_app`: message_format.IN_APP, "in VESTA" (`person`, and `places` "{in_app}").
WORDS: dict[str, dict] = {
    "fr": {
        "resent": "alerte renvoyée", "on": ("le", "à"),
        "in_app": "dans VESTA", "and": " et ", "recipients": "Destinataires: ", "status": "Statut", "to": " (à: {who})", "roles": {"owner": "Propriétaire", "fm": "FM", "guest": "Invité"}, "nobody": "personne",
        "sent": "Envoyé", "line": "{sent} le {at}{to}",
        "steps": {"lasting": "Répétition « toujours là » publiée", "stronger": "Signal plus fort envoyé", "new": "Alerte envoyée", "reminder": "Rappel envoyé", "escalated": "Escalade envoyée",
                  "update": "Mise à jour envoyée", "back": "Retour: alerte envoyée",
                  "still": "Alerte « toujours là » envoyée", "reopened": "Demande de réouverture envoyée",
                  "closed": "Note de clôture envoyée"},
        "lines": {"lasting": "Toujours là le {at}", "new": "Alerte envoyée le {at}{times}{to}", "back": "De retour le {at}{times}{to}"},
        "times": ", {n}e fois en {days} jours", "since": " depuis {since}", "repeats": ", {n} fois", "by": " par {who}", "acted": "{what} le {when}", "cleared": "Résolu",
        "night": {"watched": "surveillé jusqu’à {until}", "closed": "Clôturé", "not_back": "il n’est pas revenu"},
        "colon": ": ", "stop": ".", "sep": ", ", "new_alert": "Nouvelle alerte", "still_open": "Toujours en cours",
        "earlier": ("… {n} notification précédente", "… {n} notifications précédentes"),
        "units": ("s", "min", "h", "j"),
        "places": {"done": {"telegram": "Terminé sur Telegram", "tablet": "Terminé {in_app}"}, "lasting": {"telegram": "Pas un problème sur Telegram", "tablet": "Pas un problème {in_app}"}, "taken": {"telegram": "Ticket ouvert sur Telegram"}},
        "cockpit": {"closed": "Terminé dans le Cockpit", "nothing": "Aucune action nécessaire dans le Cockpit", "lasting": "Pas un problème dans le Cockpit", "help": "Aide demandée dans le Cockpit", "taken": "Ticket ouvert dans le Cockpit", "reopened": "Rouvert dans le Cockpit",
                    "look_again": "Merci de vérifier à nouveau."},
    },
    "id": {
        "resent": "peringatan dikirim lagi", "on": ("pada", "pukul"),
        "in_app": "di VESTA", "and": " dan ", "recipients": "Penerima: ", "status": "Status", "to": " (kepada: {who})", "roles": {"owner": "Pemilik", "fm": "FM", "guest": "Tamu"}, "nobody": "tidak ada",
        "sent": "Terkirim", "line": "{sent} {at}{to}",
        "steps": {"lasting": "Pengulangan \"masih ada\" diposting", "stronger": "Sinyal lebih kuat terkirim", "new": "Peringatan terkirim", "reminder": "Pengingat terkirim", "escalated": "Eskalasi terkirim",
                  "update": "Pembaruan terkirim", "back": "Kembali: peringatan terkirim",
                  "still": "Peringatan \"masih ada\" terkirim", "reopened": "Permintaan buka kembali terkirim",
                  "closed": "Catatan penutupan terkirim"},
        "lines": {"lasting": "Masih ada pada {at}", "new": "Peringatan terkirim {at}{times}{to}", "back": "Muncul lagi {at}{times}{to}"},
        "times": ", ke-{n} kali dalam {days} hari", "since": " sejak {since}", "repeats": ", {n} kali", "by": " oleh {who}", "acted": "{what} pada {when}", "cleared": "Selesai",
        "night": {"watched": "dipantau sampai {until}", "closed": "Ditutup", "not_back": "tidak muncul lagi"},
        "colon": ": ", "stop": ".", "sep": ", ", "new_alert": "Peringatan baru", "still_open": "Masih terbuka",
        "earlier": ("… {n} pemberitahuan sebelumnya", "… {n} pemberitahuan sebelumnya"),
        "units": ("dtk", "mnt", "jam", "hr"),
        "places": {"done": {"telegram": "Selesai di Telegram", "tablet": "Selesai {in_app}"}, "lasting": {"telegram": "Bukan masalah di Telegram", "tablet": "Bukan masalah {in_app}"}, "taken": {"telegram": "Tiket dibuka di Telegram"}},
        "cockpit": {"closed": "Selesai di Cockpit", "nothing": "Tidak perlu tindakan di Cockpit", "lasting": "Bukan masalah di Cockpit", "help": "Bantuan diminta di Cockpit", "taken": "Tiket dibuka di Cockpit", "reopened": "Dibuka kembali di Cockpit",
                    "look_again": "Mohon periksa lagi."},
    },
    "de": {
        "resent": "Alarm erneut gesendet", "on": ("am", "um"),
        "in_app": "in VESTA", "and": " und ", "recipients": "Empfänger: ", "status": "Status", "to": " (an: {who})", "roles": {"owner": "Eigentümer", "fm": "FM", "guest": "Gast"}, "nobody": "niemand",
        "sent": "Gesendet", "line": "{sent} am {at}{to}",
        "steps": {"lasting": "Wiederholung „noch da“ gepostet", "stronger": "Stärkeres Signal gesendet", "new": "Alarm gesendet", "reminder": "Erinnerung gesendet", "escalated": "Eskalation gesendet",
                  "update": "Aktualisierung gesendet", "back": "Zurück: Alarm gesendet",
                  "still": "Alarm „noch da“ gesendet", "reopened": "Bitte um Wiedereröffnung gesendet",
                  "closed": "Abschlussnachricht gesendet"},
        "lines": {"lasting": "Noch da am {at}", "new": "Alarm gesendet am {at}{times}{to}", "back": "Wieder da am {at}{times}{to}"},
        "times": ", {n}. Mal in {days} Tagen", "since": " seit {since}", "repeats": ", {n} Mal", "by": " von {who}", "acted": "{what} am {when}", "cleared": "Behoben",
        "night": {"watched": "beobachtet bis {until}", "closed": "Geschlossen", "not_back": "nicht wiedergekommen"},
        "colon": ": ", "stop": ".", "sep": ", ", "new_alert": "Neuer Alarm", "still_open": "Weiterhin offen",
        "earlier": ("… {n} frühere Meldung", "… {n} frühere Meldungen"),
        "units": ("s", "Min.", "Std.", "Tg."),
        "places": {"done": {"telegram": "Auf Telegram erledigt", "tablet": "Erledigt {in_app}"}, "lasting": {"telegram": "Auf Telegram kein Problem", "tablet": "Kein Problem {in_app}"}, "taken": {"telegram": "Ticket auf Telegram eröffnet"}},
        "cockpit": {"closed": "Im Cockpit erledigt", "nothing": "Im Cockpit keine Maßnahme nötig", "lasting": "Im Cockpit kein Problem", "help": "Hilfe im Cockpit angefordert", "taken": "Ticket im Cockpit eröffnet", "reopened": "Im Cockpit wieder geöffnet",
                    "look_again": "Bitte noch einmal prüfen."},
    },
    "es": {
        "resent": "alerta enviada de nuevo", "on": ("el", "a las"),
        "in_app": "en VESTA", "and": " y ", "recipients": "Destinatarios: ", "status": "Estado", "to": " (para: {who})", "roles": {"owner": "Propietario", "fm": "FM", "guest": "Invitado"}, "nobody": "nadie",
        "sent": "Enviado", "line": "{sent} el {at}{to}",
        "steps": {"lasting": "Repetición «sigue ahí» publicada", "stronger": "Señal más fuerte enviada", "new": "Alerta enviada", "reminder": "Recordatorio enviado", "escalated": "Escalado enviado",
                  "update": "Actualización enviada", "back": "De vuelta: alerta enviada",
                  "still": "Alerta «sigue ahí» enviada", "reopened": "Solicitud de reapertura enviada",
                  "closed": "Nota de cierre enviada"},
        "lines": {"lasting": "Sigue ahí el {at}", "new": "Alerta enviada el {at}{times}{to}", "back": "De vuelta el {at}{times}{to}"},
        "times": ", {n}.ª vez en {days} días", "since": " desde {since}", "repeats": ", {n} veces", "by": " por {who}", "acted": "{what} el {when}", "cleared": "Resuelto",
        "night": {"watched": "vigilado hasta {until}", "closed": "Cerrado", "not_back": "no volvió"},
        "colon": ": ", "stop": ".", "sep": ", ", "new_alert": "Nueva alerta", "still_open": "Sigue abierta",
        "earlier": ("… {n} aviso anterior", "… {n} avisos anteriores"),
        "units": ("s", "min", "h", "d"),
        "places": {"done": {"telegram": "Hecho en Telegram", "tablet": "Hecho {in_app}"}, "lasting": {"telegram": "No es un problema en Telegram", "tablet": "No es un problema {in_app}"}, "taken": {"telegram": "Ticket abierto en Telegram"}},
        "cockpit": {"closed": "Hecho en el Cockpit", "nothing": "No se necesita acción en el Cockpit", "lasting": "No es un problema en el Cockpit", "help": "Ayuda pedida en el Cockpit", "taken": "Ticket abierto en el Cockpit", "reopened": "Reabierto en el Cockpit",
                    "look_again": "Por favor, revíselo de nuevo."},
    },
    "it": {
        "resent": "avviso inviato di nuovo", "on": ("il", "alle"),
        "in_app": "in VESTA", "and": " e ", "recipients": "Destinatari: ", "status": "Stato", "to": " (a: {who})", "roles": {"owner": "Proprietario", "fm": "FM", "guest": "Ospite"}, "nobody": "nessuno",
        "sent": "Inviato", "line": "{sent} il {at}{to}",
        "steps": {"lasting": "Ripetizione «ancora presente» pubblicata", "stronger": "Segnale più forte inviato", "new": "Avviso inviato", "reminder": "Promemoria inviato", "escalated": "Escalation inviata",
                  "update": "Aggiornamento inviato", "back": "Di nuovo: avviso inviato",
                  "still": "Avviso «ancora presente» inviato", "reopened": "Richiesta di riapertura inviata",
                  "closed": "Nota di chiusura inviata"},
        "lines": {"lasting": "Ancora presente il {at}", "new": "Avviso inviato il {at}{times}{to}", "back": "Di nuovo il {at}{times}{to}"},
        "times": ", {n}ª volta in {days} giorni", "since": " da {since}", "repeats": ", {n} volte", "by": " da {who}", "acted": "{what} il {when}", "cleared": "Risolto",
        "night": {"watched": "sorvegliato fino a {until}", "closed": "Chiuso", "not_back": "non è tornato"},
        "colon": ": ", "stop": ".", "sep": ", ", "new_alert": "Nuovo avviso", "still_open": "Ancora aperto",
        "earlier": ("… {n} notifica precedente", "… {n} notifiche precedenti"),
        "units": ("s", "min", "h", "g"),
        "places": {"done": {"telegram": "Fatto su Telegram", "tablet": "Fatto {in_app}"}, "lasting": {"telegram": "Non è un problema su Telegram", "tablet": "Non è un problema {in_app}"}, "taken": {"telegram": "Ticket aperto su Telegram"}},
        "cockpit": {"closed": "Fatto nel Cockpit", "nothing": "Nessuna azione necessaria nel Cockpit", "lasting": "Non è un problema nel Cockpit", "help": "Aiuto chiesto nel Cockpit", "taken": "Ticket aperto nel Cockpit", "reopened": "Riaperto nel Cockpit",
                    "look_again": "Si prega di ricontrollare."},
    },
    "nl": {
        "resent": "melding opnieuw verzonden", "on": ("op", "om"),
        "in_app": "in VESTA", "and": " en ", "recipients": "Ontvangers: ", "status": "Status", "to": " (aan: {who})", "roles": {"owner": "Eigenaar", "fm": "FM", "guest": "Gast"}, "nobody": "niemand",
        "sent": "Verzonden", "line": "{sent} op {at}{to}",
        "steps": {"lasting": "Herhaling 'nog steeds' geplaatst", "stronger": "Sterker signaal verzonden", "new": "Melding verzonden", "reminder": "Herinnering verzonden", "escalated": "Escalatie verzonden",
                  "update": "Update verzonden", "back": "Terug: melding verzonden",
                  "still": "Melding 'nog steeds' verzonden", "reopened": "Verzoek tot heropenen verzonden",
                  "closed": "Afsluitbericht verzonden"},
        "lines": {"lasting": "Nog steeds aanwezig op {at}", "new": "Melding verzonden op {at}{times}{to}", "back": "Terug op {at}{times}{to}"},
        "times": ", {n}e keer in {days} dagen", "since": " sinds {since}", "repeats": ", {n} keer", "by": " door {who}", "acted": "{what} op {when}", "cleared": "Opgelost",
        "night": {"watched": "bewaakt tot {until}", "closed": "Gesloten", "not_back": "niet teruggekomen"},
        "colon": ": ", "stop": ".", "sep": ", ", "new_alert": "Nieuwe melding", "still_open": "Nog open",
        "earlier": ("… {n} eerdere melding", "… {n} eerdere meldingen"),
        "units": ("s", "min", "u", "d"),
        "places": {"done": {"telegram": "Gedaan via Telegram", "tablet": "Gedaan {in_app}"}, "lasting": {"telegram": "Geen probleem via Telegram", "tablet": "Geen probleem {in_app}"}, "taken": {"telegram": "Ticket geopend via Telegram"}},
        "cockpit": {"closed": "Gedaan in de Cockpit", "nothing": "Geen actie nodig in de Cockpit", "lasting": "Geen probleem in de Cockpit", "help": "Hulp gevraagd in de Cockpit", "taken": "Ticket geopend in de Cockpit", "reopened": "Heropend in de Cockpit",
                    "look_again": "Kijk er alstublieft opnieuw naar."},
    },
    "zh": {
        "resent": "已再次发送警报",
        "in_app": "在 VESTA 中", "with": "，", "and": "和", "recipients": "收件人：", "status": "状态", "to": " (发给: {who})", "roles": {"owner": "业主", "fm": "FM", "guest": "访客"}, "nobody": "无人",
        "sent": "已发送", "line": "{at} {sent}{to}",
        "steps": {"lasting": "已发布“仍存在”重复提醒", "stronger": "已发送更强信号", "new": "已发送警报", "reminder": "已发送提醒", "escalated": "已发送升级通知", "update": "已发送更新",
                  "back": "再次出现：已发送警报", "still": "已发送“仍存在”警报", "reopened": "已发送重新打开请求",
                  "closed": "已发送关闭通知"},
        "lines": {"lasting": "{at} 仍存在", "new": "{at} 已发送警报{times}{to}", "back": "{at} 再次出现{times}{to}"},
        "times": "，{days} 天内第 {n} 次", "since": "（自 {since} 起）", "repeats": "，{n} 次", "by": "，操作人：{who}", "acted": "{when} {what}", "cleared": "已解除",
        "night": {"watched": "观察至{until}", "closed": "已关闭", "not_back": "未再出现"},
        "colon": "：", "stop": "。", "sep": "，", "new_alert": "新警报", "still_open": "仍未解决",
        "earlier": ("… 之前 {n} 条通知", "… 之前 {n} 条通知"),
        "units": ("秒", "分钟", "小时", "天"), "tight": True,
        "places": {"done": {"telegram": "已在 Telegram 中完成", "tablet": "已{in_app}完成"}, "lasting": {"telegram": "已在 Telegram 中标记为不是问题", "tablet": "已{in_app}标记为不是问题"}, "taken": {"telegram": "已在 Telegram 中开单"}},
        "cockpit": {"closed": "已在 Cockpit 中完成", "nothing": "已在 Cockpit 中标记为无需处理", "lasting": "已在 Cockpit 中标记为不是问题", "help": "已在 Cockpit 中请求协助", "taken": "已在 Cockpit 中开单", "reopened": "已在 Cockpit 中重新打开",
                    "look_again": "请再次检查。"},
    },
    "ja": {
        "resent": "アラートを再送信",
        "in_app": "VESTAで", "with": "、", "and": "と", "recipients": "宛先：", "status": "状況", "to": " (宛先: {who})", "roles": {"owner": "オーナー", "fm": "FM", "guest": "ゲスト"}, "nobody": "なし",
        "sent": "送信済み", "line": "{at} {sent}{to}",
        "steps": {"lasting": "「継続中」の繰り返しを投稿", "stronger": "より強い信号を送信", "new": "アラート送信", "reminder": "リマインダー送信", "escalated": "エスカレーション送信",
                  "update": "更新送信", "back": "再発：アラート送信", "still": "「継続中」アラート送信",
                  "reopened": "再オープン依頼送信", "closed": "終了通知送信"},
        "lines": {"lasting": "{at} 継続中", "new": "{at} アラート送信{times}{to}", "back": "{at} 再発{times}{to}"},
        "times": "、{days}日間で{n}回目", "since": "（{since}から）", "repeats": "、{n}回", "by": "、操作者：{who}", "acted": "{when} {what}", "cleared": "解除",
        "night": {"watched": "{until}まで監視", "closed": "終了", "not_back": "再発なし"},
        "colon": "：", "stop": "。", "sep": "、", "new_alert": "新しいアラート", "still_open": "未解決",
        "earlier": ("… 以前の通知 {n} 件", "… 以前の通知 {n} 件"),
        "units": ("秒", "分", "時間", "日"), "tight": True,
        "places": {"done": {"telegram": "Telegramで完了", "tablet": "{in_app}完了"}, "lasting": {"telegram": "Telegramで問題なしに設定", "tablet": "{in_app}問題なしに設定"}, "taken": {"telegram": "Telegramでチケット作成"}},
        "cockpit": {"closed": "Cockpitで完了", "nothing": "Cockpitで対応不要に設定", "lasting": "Cockpitで問題なしに設定", "help": "Cockpitで支援を依頼", "taken": "Cockpitでチケット作成", "reopened": "Cockpitで再オープン",
                    "look_again": "もう一度確認してください。"},
    },
    "ko": {
        "resent": "알림 다시 전송",
        "in_app": "VESTA에서", "with": ", ", "and": " 및 ", "recipients": "수신: ", "status": "상태", "to": " (수신: {who})", "roles": {"owner": "소유자", "fm": "FM", "guest": "게스트"}, "nobody": "없음",
        "sent": "전송됨", "line": "{at} {sent}{to}",
        "steps": {"lasting": "'계속됨' 반복 알림 게시", "stronger": "더 강한 신호 전송", "new": "알림 전송", "reminder": "리마인더 전송", "escalated": "에스컬레이션 전송", "update": "업데이트 전송",
                  "back": "재발: 알림 전송", "still": "'계속됨' 알림 전송", "reopened": "재개 요청 전송",
                  "closed": "종료 알림 전송"},
        "lines": {"lasting": "{at} 계속됨", "new": "{at} 알림 전송{times}{to}", "back": "{at} 재발{times}{to}"},
        "times": ", {days}일 동안 {n}번째", "since": " ({since}부터)", "repeats": ", {n}회", "by": ", 처리자: {who}", "acted": "{when} {what}", "cleared": "해제됨",
        "night": {"watched": "{until}까지 감시", "closed": "종료", "not_back": "다시 발생하지 않음"},
        "colon": ": ", "stop": ".", "sep": ", ", "new_alert": "새 알림", "still_open": "아직 열림",
        "earlier": ("… 이전 알림 {n}건", "… 이전 알림 {n}건"),
        "units": ("초", "분", "시간", "일"), "tight": True,
        "places": {"done": {"telegram": "Telegram에서 완료됨", "tablet": "{in_app} 완료됨"}, "lasting": {"telegram": "Telegram에서 문제 아님으로 표시됨", "tablet": "{in_app} 문제 아님으로 표시됨"}, "taken": {"telegram": "Telegram에서 티켓 생성됨"}},
        "cockpit": {"closed": "Cockpit에서 완료됨", "nothing": "Cockpit에서 조치 불필요로 표시됨", "lasting": "Cockpit에서 문제 아님으로 표시됨", "help": "Cockpit에서 도움 요청됨", "taken": "Cockpit에서 티켓 생성됨", "reopened": "Cockpit에서 다시 열림",
                    "look_again": "다시 확인해 주세요."},
    },
}


def lang_of(code) -> str:
    """A chat's language as written here: its code when this table has it, else English."""
    return code if isinstance(code, str) and code in WORDS else "en"


def _w(lang: str) -> dict | None:
    """The language's words; None for English (message_format's own)."""
    return WORDS.get(lang_of(lang))


def label(lang: str = "en") -> str:
    """The label of an alert's where-it-stands section: "Status", "Statut", "状态"."""
    w = _w(lang)
    return w["status"] if w else mf.STATUS


#: Every language's label: message_layout.parts finds the Status section of an alert in any of them.
LABELS = tuple(dict.fromkeys([mf.STATUS] + [w["status"] for w in WORDS.values()]))


def who(roles, lang: str = "en") -> str:
    """The roles as a card's Status line names them, in message_format.ROLES order: "Owner & FM", "Propriétaire & FM"."""
    w = _w(lang)
    if not w:
        return mf.audience(roles)
    wanted = set(roles or ())
    return mf.AND.join(w["roles"][r] for r in mf.ROLES if r in wanted)


def nobody(lang: str = "en") -> str:
    """Whom a step to no role names."""
    w = _w(lang)
    return w["nobody"] if w else "nobody"


def to_tail(whom: str, lang: str = "en") -> str:
    """The end of every Status line: " (to: FM)", " (à: FM)"."""
    w = _w(lang)
    return (w["to"] if w else " (to: {who})").format(who=whom)


#: The end of a line that says whom (`to_tail`), in any language.
_TAIL = re.compile("(?:" + "|".join(re.escape(to_tail("\0", lang)).replace(re.escape("\0"), "[^()]+")
                                    for lang in ("en", *WORDS)) + ")$")


def without_whom(line: str) -> str:
    """A Status line without its "(to: …)" (`to_tail`), whatever its language: for a message whose last line names its
    recipients itself, when it is shared (`with_recipients`)."""
    return _TAIL.sub("", line)


def recipients(roles, lang: str = "en") -> str:
    """Roles as a sentence names them, in message_format.ROLES order: "Owner and FM", "Propriétaire et FM"."""
    w = _w(lang)
    names = w["roles"] if w else mf.ROLE_SHORT
    return (w["and"] if w else mf.AND_WORD).join(names[r] for r in mf.ROLES if r in set(roles or ()))


def with_recipients(line: str, roles, lang: str = "en") -> str:
    """A message's last line with whom it is shared with (`roles`: message_format.shared_with), in brackets before its
    full stop: "New alert (Owner and FM)", "Cleared at 19:05. Watch 1h (Owner and FM)." — "Recipients: Owner and FM" for
    a message that has no last line (a report); `line` as it is for no role.

    ⚠️ THE ONE WRITER (owner, 2027-01-02: "make it gracefully for all potential footer messages"): every kind of message
    and every last line gets them here; `split_recipients` reads them back."""
    whom = recipients(roles, lang)
    if not whom:
        return line
    if not line.strip():
        return ((w := _w(lang)) and w["recipients"] or mf.RECIPIENTS) + whom
    end = re.search(r"(?<![.…])[.。]$", line)
    return f"{line[:end.start()]} ({whom}){end.group(0)}" if end else f"{line} ({whom})"


#: What `with_recipients` writes, every language, several roles: the brackets at a line's end, or the whole line.
_ALL_ROLES = "|".join(re.escape(recipients(mf.ROLES, lang)) for lang in LANGS)
_SHARED = re.compile(rf" \((?:{_ALL_ROLES})\)([.。]?)$")
#: ⚠️ THE ROLES ALONE: a villa message whose own text ends "Recipients: Jim" keeps that line.
_RECIPIENTS = frozenset(with_recipients("", mf.ROLES, lang) for lang in LANGS)


def is_recipients(line: str) -> bool:
    """Is `line` the last line of a shared message that has no other ("Recipients: Owner and FM"), in any language?"""
    return line in _RECIPIENTS


def split_recipients(line: str) -> tuple[str, list[str]]:
    """(a message's last line without its recipients, the roles they were): `with_recipients` read back, for a message to
    every role (the only one the villa's own messages name); (line, []) for a line that names none."""
    if is_recipients(line):
        return "", list(mf.ROLES)
    m = _SHARED.search(line)
    return (line[:m.start()] + m.group(1), list(mf.ROLES)) if m else (line, [])


def moved_recipients(line: str, new: str) -> tuple[str, str]:
    """(`line` without its recipients, `new` with them, in the language `line` says them): a message's last line replaced
    or followed by `new`. Both as they are when `line` names none."""
    bare, roles = split_recipients(line)
    said = lambda lang: with_recipients(bare, roles, lang)      # noqa: E731
    return (bare, with_recipients(new, roles, next(x for x in LANGS if said(x) == line))) if roles else (line, new)


def sep(lang: str = "en") -> str:
    """Between a step and the desk's words on a bottom line (notice.STEP_SEP in English)."""
    w = _w(lang)
    return w["sep"] if w else ", "


def times(n, days: int, lang: str = "en") -> str:
    """How many times this week, after a step's moment: ", 6th time in 7 days", ", 6e fois en 7 jours"; "" for the
    first time or an older record that has no count."""
    if not (isinstance(n, int) and not isinstance(n, bool) and n > 1):
        return ""
    w = _w(lang)
    return w["times"].format(n=n, days=days) if w else f", {_ordinal_en(n)} time in {days} days"


def again(n, days: int, lang: str = "en") -> str:
    """How many times in how many days, THE phrase: "2nd time in 7 days", "2e fois en 7 jours" — `times` without the
    separator before it; "" for the first time.

    ⚠️ ONE PHRASE FOR ONE NUMBER (architecture review round 11, card 2): the same count read "Back again: 2 times in 7
    days" (the alert desk's own words), "2nd time in 7 days" (a card's Status), "(again: 2 times in 7 days)" (a
    problem's name, English in a French chat). Every one of them is this phrase now."""
    return times(n, days, lang).lstrip(", ，、")


def repeats(n, lang: str = "en") -> str:
    """How often a step came in a row, after its moment: ", 3 times", ", 3 fois" (message_format.REPEATS); "" once."""
    if not (isinstance(n, int) and not isinstance(n, bool) and n > 1):
        return ""
    w = _w(lang)
    return (w["repeats"] if w else mf.REPEATS).format(n=n)


def step(stage: str | None, at: str, times_text: str, whom: str, lang: str = "en", repeated=None,
         since: str | None = None) -> str:
    """A step as a card's Status says it — what was sent, when, to whom (message_format.STEPS, its words in `lang`);
    `repeated`: how many times it came in a row, said before whom ("…18:35, 3 times (to: Owner & FM)"); `since`: since
    when it lasts, after the count (a lasting repeat: "Still there at 18:46, 11 times since 13:30")."""
    w = _w(lang)
    s = mf.STEPS.get(stage or "")
    if not w:
        line = (s.line if s else "{sent} {at} (to: {who})").format(
            sent=s.sent if s else "Sent", at=at, times=times_text, who=whom)
    else:
        sent = w["steps"].get(stage or "", w["sent"]) if s else w["sent"]
        line = (w["lines"].get(stage or "", w["line"]) if s else w["line"]).format(
            sent=sent, at=at, times=times_text, to=to_tail(whom, lang))
    more, to = repeats(repeated, lang), to_tail(whom, lang)
    if since:
        more += (w["since"] if w else mf.SINCE).format(since=since)
    return f"{line.removesuffix(to)}{more}{to}" if more and line.endswith(to) else line + more


def resent(line: str, whom: str, lang: str = "en") -> str:
    """A visit's step line with its card sent again for it, said after its words: "Test door opened, 05:14: alert sent
    again (to: Owner & FM)" (message_format.RESENT)."""
    w = _w(lang)
    return f"{line}{colon(lang)}{w['resent'] if w else mf.RESENT}{to_tail(whom, lang)}"


def on_words(lang: str = "en") -> tuple[tuple[str, str], ...]:
    """The words a moment follows when it is a day ("on") and when it is a time alone ("at"), `lang`'s then English's
    (message_format.ON): "Cleared on 07/11/2026 23:10", "Cleared at 23:10"."""
    w = _w(lang)
    return tuple(dict.fromkeys(([tuple(w["on"])] if w and w.get("on") else []) + [mf.ON]))


def moments(text: str, day, lang: str = "en") -> str:
    """A Status line of an alert whose day is `day` (a date; None: not known) with its moments as timeutil.status_moment
    writes them — "Alert sent 05:14", "Cleared at 05:23", "Reminder sent 08/11 09:20" — the words before a moment in
    `lang` and in English (a line a skill wrote in English only), as said now (`said_now`)."""
    return status_moments(said_now(text, lang), day, on_words(lang))[0]


def person(name: str, lang: str = "en", line: str = "") -> str:
    """A name as `line`, in `lang`, says it (message_format.person): "Propriétaire dans VESTA", "Propriétaire"."""
    w = _w(lang)
    return mf.person(name, line, *((w["roles"], w["in_app"], w.get("with", " ")) if w else ()))


def said_now(text: str, lang: str = "en") -> str:
    """A line kept before, in `lang`, as said now (message_format.said_now), each name in brackets as `person` says it:
    "Pas un problème dans VESTA UI le 00:34 (Owner at the tablet)" reads "Pas un problème dans VESTA le 00:34
    (Propriétaire)"."""
    text = mf.said_now(text)
    return re.sub(r"\(([^()]*)\)", lambda m: f"({person(m.group(1), lang, text[:m.start()])})", text)


def by(what: str, whom: str = "", lang: str = "en") -> str:
    """`what` and who did it: "Done by JM", "Terminé par JM" (message_format.by)."""
    w = _w(lang)
    if not w:
        return mf.by(what, whom)
    return what + (w["by"].format(who=person(whom, lang, what)) if whom else "")


def acted(what: str, when: str, whom: str = "", lang: str = "en") -> str:
    """A person's act: "Done on 19/10/2026 02:10 by JM", "Terminé le 19/10/2026 02:10 par JM" (message_format.acted)."""
    w = _w(lang)
    if not w:
        return mf.acted(what, when, whom)
    return w["acted"].format(what=what, when=when) + (w["by"].format(who=person(whom, lang, what)) if whom else "")


def cockpit(act: str, when: str, whom: str = "", lang: str = "en") -> str:
    """What a person did in the Cockpit (message_format.COCKPIT: "closed", "taken", "reopened"), as a line says it in
    `lang`: "Done in the Cockpit on 11/10/2026 07:05 by JM", "Terminé dans le Cockpit le 11/10/2026 07:05 par JM"."""
    w = _w(lang)
    return acted(w["cockpit"][act] if w else mf.COCKPIT[act], when, whom, lang)


def closed_where(where: str, when: str, whom: str = "", lang: str = "en") -> str:
    """A person's close (or take-on) as a line says it in `lang`, `where` its English words (message_format.DONE_IN,
    LASTING_IN, NOTHING_IN, TAKEN_IN: "Done on Telegram", "Not a problem in the Cockpit"): "Terminé sur Telegram le 05/11/2026 04:16 par JM". Words not among
    them stay as they are, in English.

    ⚠️ EVERY PLACE, NOT ONLY THE COCKPIT (architecture review 24): the night check's French message said "Done on
    Telegram on … (JM)." in English: only the Cockpit's close had its words in each language."""
    where = mf.said_now(where)
    for kind, table in (("done", mf.DONE_IN), ("lasting", mf.LASTING_IN), ("nothing", mf.NOTHING_IN), ("taken", mf.TAKEN_IN)):
        place = next((p for p, w in table.items() if w == where), None)
        if place == mf.IN_COCKPIT:
            return cockpit({"done": "closed"}.get(kind, kind), when, whom, lang)
        w = _w(lang)
        if place is not None and w:
            return acted(w["places"][kind][place].format(in_app=w["in_app"]), when, whom, lang)
    return mf.acted(where, when, whom)


def look_again(lang: str = "en") -> str:
    """The ask after a reopening: "Please look again.", "Merci de vérifier à nouveau."."""
    w = _w(lang)
    return w["cockpit"]["look_again"] if w else mf.COCKPIT["look_again"]


def colon(lang: str = "en") -> str:
    """Before a tail: ": ", "：" (message_format writes ": " in English)."""
    w = _w(lang)
    return w["colon"] if w else ": "


def space(lang: str = "en") -> str:
    """Between two sentences: " ", none in a language written without (`tight`)."""
    w = _w(lang)
    return "" if w and w.get("tight") else " "


def stop(lang: str = "en") -> str:
    """A sentence's end: ".", "。"."""
    w = _w(lang)
    return w["stop"] if w else "."


def pressed(label_: str, name: str, time: str = "{time}", lang: str = "en") -> str:
    """A pressed button's line (message_format.PRESSED): "Done on {time} by JM.", the label in the chat's language."""
    if not _w(lang):
        return mf.PRESSED.format(label=label_, name=name, time=time)
    return acted(label_, time, name, lang) + stop(lang)


def closing(tail: str = "", lang: str = "en") -> str:
    """How an alert that is over says it (message_format.closing): "Cleared on {time}: <tail>.", "Résolu le {time}:
    <tail>."; "{time}" filled when shown."""
    w = _w(lang)
    if not w:
        return mf.closing(tail)
    return acted(w["cleared"], "{time}", "", lang) + (f"{w['colon']}{tail}" if tail else "") + w["stop"]


def watched(time: str, until: str, lang: str = "en") -> str:
    """A night check's fault that cleared, watched until the next night check: "Cleared on 11/10/2026 06:00: watched
    until 02:00.", "Résolu le …: surveillé jusqu'à 02:00." (closing, message_format.NIGHT)."""
    w = _w(lang)
    tail = (w["night"] if w else mf.NIGHT)["watched"].format(until=until)
    return closing(tail, lang).replace("{time}", time)


def not_back(time: str, lang: str = "en") -> str:
    """A night check's watched fault that night did not find again: "Closed on 12/10/2026 02:00: it did not come back."
    (acted, message_format.NIGHT)."""
    w = _w(lang)
    night = w["night"] if w else mf.NIGHT
    return acted(night["closed"], time, "", lang) + colon(lang) + night["not_back"] + stop(lang)


def stage_words(word: str, time: str = "", lang: str = "en") -> str:
    """A stage's own bottom line (message_format.stage_words): "New alert", "Still open", "Cleared on <time>." — with no
    time to give, the moment left out ("Cleared.")."""
    w = _w(lang)
    if not w:
        return mf.stage_words(word, time)
    if word in mf.CLOSED_STAGES:
        return closing("", lang).replace("{time}", time) if time else w["cleared"] + w["stop"]
    return w["new_alert"] if word == "new" else w["still_open"]


def monitoring(word: str, until: str, lang: str = "en") -> str:
    """An open visit's own bottom line: its stage's words, then until when it is monitored, in the desk's words for the
    chat's language (words.yaml visit_monitoring, English for one it lacks): "New alert, monitoring until 07/11/2026
    06:40" — the moment shortened by the alert's day when drawn (layout.status_shown). Its stage's words alone without
    them. ⚠️ THE VILLA'S OWN COPY OF THE DESK (architecture review part three, 2026-11-20): its words.yaml as edited
    there, read again when it changes (skill_words) — never the release's."""
    said = skill_words.words(mf.ALERT_DESK, "visit_monitoring")
    words = said.get(lang_of(lang)) or said.get("en")
    return f"{stage_words(word, lang=lang)}{sep(lang)}{words.replace('{time}', until)}" if words else stage_words(word, lang=lang)


def earlier(n: int, lang: str = "en") -> str:
    """The line counting the history lines left out: "… 3 earlier notices" (layout.render, notice._kept)."""
    w = _w(lang)
    if not w:
        return f"… {n} earlier notice{'s' if n > 1 else ''}"
    return w["earlier"][0 if n == 1 else 1].format(n=n)


def duration(seconds: float, lang: str = "en") -> str:
    """A duration as timeutil.lasting words it ("1h 30min"), its units in `lang` ("1Std. 30Min.", "1小时30分钟"): each
    unit joined to its number (owner, 2026-10-24), the parts apart by a space — none where `tight`."""
    words = lasting(seconds)
    w = _w(lang)
    if not w:
        return words
    unit = dict(zip(("s", "min", "h", "d"), w["units"]))
    out = [f"{n}{unit[u]}" for n, u in re.findall(r"(\d+)([a-z]+)", words)]
    return ("" if w.get("tight") else " ").join(out)


def pick(text: str, texts: dict | None, lang: str = "en") -> str:
    """A skill's words for a chat of `lang`: its own version in `texts` ({language: text}, a skill's `status_in`), else
    `text` (the English it always gives) — a skill edited before this, or a language it does not write, reads English."""
    got = (texts or {}).get(lang_of(lang)) if isinstance(texts, dict) else None
    return got if isinstance(got, str) and got.strip() else (text or "")
