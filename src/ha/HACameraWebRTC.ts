// src/ha/HACameraWebRTC.ts
// Play a camera over WebRTC, through Home Assistant's own negotiation.
//
// ⚠️ THIS IS HOME ASSISTANT'S PATH, NOT A NEW ONE. HA's own camera view asks
// `camera/capabilities` and plays WebRTC whenever the camera offers it — which
// every camera with an RTSP source does once HA's built-in go2rtc is loaded.
// The kiosk only ever asked for HLS, and HLS cannot start fast: HA has to open
// the camera's RTSP stream, wait for a keyframe and cut segments before the
// first playlist exists. Measured on a live property: 7s from opening the feed
// to the first playlist, during which the panel showed the camera's SNAPSHOT —
// a different stream (4:3, refreshed every ~2s) from the one that then played.
//
// Signalling rides the existing websocket (so the proxy's auth and role gate
// apply to it like any other frame). The media itself is peer-to-peer between
// this browser and go2rtc; the ICE servers are HA's own client configuration,
// never a host this app names.

import type { HAWebSocket } from "./HAWebSocket";

// ⚠️ ASKED ONCE PER CAMERA, BOTH AT ONCE (owner, 2026-12-06: "I see the rolling icon for few seconds"). Every
// opening asked `camera/capabilities`, waited, then asked `camera/webrtc/get_client_config`, waited, and only then
// sent its offer: two round trips over a remote link before anything started, and the answers never change. Now both
// go out together on a camera's first opening and the answer is kept for the page's life; a failed question, or a
// feed that then failed, forgets it so the next opening asks again. No stream is opened by asking.
const plans = new WeakMap<HAWebSocket, Map<string, Promise<RTCConfiguration | null>>>();

/** How to start this camera over WebRTC: HA's ICE configuration, or null
 *  when the camera offers no WebRTC (the caller then uses HLS as before). */
export function cameraWebRtcPlan(ws: HAWebSocket, entityId: string): Promise<RTCConfiguration | null> {
  let byCamera = plans.get(ws);
  if (!byCamera) { byCamera = new Map(); plans.set(ws, byCamera); }
  const known = byCamera.get(entityId);
  if (known) return known;
  const caps = ws.sendMessage<{ frontend_stream_types?: string[] }>(
    "camera/capabilities", { entity_id: entityId });
  const config = ws.sendMessage<{ configuration?: RTCConfiguration }>(
    "camera/webrtc/get_client_config", { entity_id: entityId });
  config.catch(() => {}); // a camera without WebRTC may refuse it; caps decides
  const plan = (async () => {
    try {
      if (!(await caps).frontend_stream_types?.includes("web_rtc")) return null;
      return (await config).configuration ?? {};
    } catch {
      forgetCameraWebRtcPlan(ws, entityId);
      return null;
    }
  })();
  byCamera.set(entityId, plan);
  return plan;
}

/** Ask again at the next opening (a failed feed may mean HA's answer changed). */
export function forgetCameraWebRtcPlan(ws: HAWebSocket, entityId: string): void {
  plans.get(ws)?.delete(entityId);
}

type OfferEvent =
  | { type: "session"; session_id: string }
  | { type: "answer"; answer: string }
  | { type: "candidate"; candidate: RTCIceCandidateInit }
  | { type: "error"; code?: string; message?: string };

/**
 * Negotiate a receive-only session and attach it to `video`, with the
 * configuration cameraWebRtcPlan gave. Resolves with a
 * teardown once the offer is accepted; `onConnected` fires when the media path
 * is up (ICE connected), `onFail` on any error HA reports or a failed peer
 * connection. The first painted frame is the caller's `playing` event.
 */
export async function startCameraWebRtc(
  ws: HAWebSocket,
  entityId: string,
  video: HTMLVideoElement,
  configuration: RTCConfiguration,
  handlers: { onConnected: () => void; onFail: (reason: string) => void },
): Promise<() => void> {
  const pc = new RTCPeerConnection(configuration);
  // Same transceivers as HA's own player: receive only, audio and video.
  pc.addTransceiver("audio", { direction: "recvonly" });
  pc.addTransceiver("video", { direction: "recvonly" });
  const remote = new MediaStream();
  pc.ontrack = (e) => {
    remote.addTrack(e.track);
    if (video.srcObject !== remote) video.srcObject = remote;
    void video.play().catch(() => {}); // muted autoplay; a refusal is not a failure
  };

  let closed = false;
  let sessionId: string | null = null;
  // Local candidates found before HA has named the session wait here.
  const queued: RTCIceCandidateInit[] = [];
  const sendCandidate = (candidate: RTCIceCandidateInit) => {
    ws.sendMessage("camera/webrtc/candidate", {
      entity_id: entityId, session_id: sessionId, candidate,
    }).catch(() => {}); // one lost candidate is not a lost session
  };
  pc.onicecandidate = (e) => {
    if (!e.candidate || closed) return;
    const c = e.candidate.toJSON();
    if (sessionId) sendCandidate(c); else queued.push(c);
  };
  pc.onconnectionstatechange = () => {
    if (closed) return;
    if (pc.connectionState === "connected") handlers.onConnected();
    else if (pc.connectionState === "failed") handlers.onFail("peer connection failed");
  };

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);

  let end: (() => void) | null = null;
  const teardown = () => {
    if (closed) return;
    closed = true;
    end?.();
    pc.close();
    video.srcObject = null;
  };
  try {
    end = await ws.subscribeCommand(
      "camera/webrtc/offer", { entity_id: entityId, offer: offer.sdp },
      (raw) => {
        if (closed) return;
        const ev = raw as OfferEvent;
        if (ev.type === "session") {
          sessionId = ev.session_id;
          queued.splice(0).forEach(sendCandidate);
        } else if (ev.type === "answer") {
          pc.setRemoteDescription({ type: "answer", sdp: ev.answer })
            .catch((err: Error) => handlers.onFail(`answer rejected: ${err.message}`));
        } else if (ev.type === "candidate") {
          pc.addIceCandidate(ev.candidate).catch(() => {});
        } else if (ev.type === "error") {
          handlers.onFail(ev.message ?? ev.code ?? "the camera stream was refused");
        }
      });
  } catch (err) {
    teardown();
    throw err;
  }
  if (closed) end();
  return teardown;
}
