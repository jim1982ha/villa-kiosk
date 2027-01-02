"""What VESTA answers after a button press, in the chat's language: the short notice over the button ("Already
answered.", "Fault created.") and the line a press leaves under its message ("No fault created: declined by JM."), and
what an approval request's copies say once it is decided ("Refused on 14/12/2026 18:50 by JM. Nothing was done.").

⚠️ ONE TABLE, EACH CHAT'S LANGUAGE (owner, 2026-12-14: "do the recommended ones", answering "should the pop-ups after a
press follow each chat's language, like the card's Status? Recommended: yes."). Every answer was typed by hand, in
English only, in eight modules; one situation read "Already answered", "Already decided" or "Already continued", and
"Unknown button." was typed three times. Each situation is one entry here, written in every language the People list
offers (status_words.LANGS). FIXED words, never the AI: the owner runs the Agent without an AI key, and a press is
answered at once.

⚠️ NEVER HALF A LINE (owner, 2026-10-23): a language an entry has no words for reads the whole answer in English.
Names, titles, labels, commands and times are written as they are.
"""
from __future__ import annotations

from .message_format import ROLE_WORDS
from .status_words import LANGS, lang_of, person, who

#: Each answer, by situation: English first, then each language that has words for it.
ANSWERS: dict[str, dict[str, str]] = {
    "unknown": {
        "en": "Unknown button.", "fr": "Bouton inconnu.", "id": "Tombol tidak dikenal.", "de": "Unbekannte Schaltfläche.",
        "es": "Botón desconocido.", "it": "Pulsante sconosciuto.", "nl": "Onbekende knop.", "zh": "未知按钮。",
        "ja": "不明なボタンです。", "ko": "알 수 없는 버튼입니다."},
    "retired": {
        "en": "This button is no longer offered: press {offered}.",
        "fr": "Ce bouton n’est plus proposé: appuyez sur {offered}.",
        "id": "Tombol ini tidak ditawarkan lagi: tekan {offered}.",
        "de": "Diese Schaltfläche wird nicht mehr angeboten: drücken Sie {offered}.",
        "es": "Este botón ya no se ofrece: pulse {offered}.", "it": "Questo pulsante non è più disponibile: premi {offered}.",
        "nl": "Deze knop wordt niet meer aangeboden: druk op {offered}.", "zh": "此按钮已不再提供：请按{offered}。",
        "ja": "このボタンは提供されていません：{offered}を押してください。",
        "ko": "이 버튼은 더 이상 제공되지 않습니다: {offered}을(를) 누르세요."},
    # between the last two labels a `retired` answer names
    "or": {"en": " or ", "fr": " ou ", "id": " atau ", "de": " oder ", "es": " o ", "it": " o ", "nl": " of ",
           "zh": "或", "ja": "または", "ko": " 또는 "},
    "other_chat": {
        "en": "This button belongs to another chat.", "fr": "Ce bouton appartient à une autre discussion.",
        "id": "Tombol ini milik obrolan lain.", "de": "Diese Schaltfläche gehört zu einem anderen Chat.",
        "es": "Este botón pertenece a otro chat.", "it": "Questo pulsante appartiene a un’altra chat.",
        "nl": "Deze knop hoort bij een andere chat.", "zh": "此按钮属于另一个聊天。", "ja": "このボタンは別のチャットのものです。",
        "ko": "이 버튼은 다른 채팅의 것입니다."},
    # ⚠️ ONE SITUATION, ONE WORDING: a press on what was answered already (an alert, a request, a fault offer, an
    # answer's Continue) read "Already answered", "Already decided" or "Already continued"
    "answered": {
        "en": "Already answered.", "fr": "Déjà répondu.", "id": "Sudah dijawab.", "de": "Bereits beantwortet.",
        "es": "Ya respondido.", "it": "Già risposto.", "nl": "Al beantwoord.", "zh": "已回复。", "ja": "回答済みです。",
        "ko": "이미 응답했습니다."},
    "noted": {
        "en": "{label}: noted.", "fr": "{label}: noté.", "id": "{label}: dicatat.", "de": "{label}: notiert.",
        "es": "{label}: anotado.", "it": "{label}: annotato.", "nl": "{label}: genoteerd.", "zh": "{label}：已记录。",
        "ja": "{label}：記録しました。", "ko": "{label}: 기록됨."},
    # English only: {where} is the Kiosk's own screen name, and an unlisted chat reads English anyway
    "not_listed": {"en": "This chat is not on the villa's lists. Ask the owner to add it in {where}."},
    # ⚠️ A NAME THE PERSON CHOSE IS SAID AS SUCH (security audit 2026-12-25, A1-5): a member of a listed group with no
    # entry of their own is named by Telegram's first name, which they set themselves; a request read "Asked by
    # <that name>" and its record "Approved … (<that name>)", as for a person the lists name. English only, as every
    # name: one name per person for every chat (roster.Roster.member).
    "unlisted_member": {"en": "{name} ({group}, not listed)"},
    "unlisted_nameless": {"en": "a member of {group} (not listed)"},
    # ⚠️ SAID ONCE, WITH WHEN TO ASK AGAIN (security audit 2026-12-25, A1-6): the answers one person, or one chat, may
    # get from the AI within the window (allowance.py). {n}, {window} and {wait} are the settings' own values
    # (chat.answers_per_person, chat.answers_per_chat, people.count_window_minutes), never typed here.
    "answers_person": {
        "en": "You have had {n} answers in {window}, the most one person may get. Ask again in {wait}.",
        "fr": "Vous avez reçu {n} réponses en {window}, le maximum pour une personne. Réessayez dans {wait}.",
        "id": "Anda sudah mendapat {n} jawaban dalam {window}, batas untuk satu orang. Tanyakan lagi dalam {wait}.",
        "de": "Sie haben in {window} {n} Antworten erhalten, das Maximum für eine Person. Fragen Sie in {wait} erneut.",
        "es": "Ha recibido {n} respuestas en {window}, el máximo para una persona. Vuelva a preguntar en {wait}.",
        "it": "Hai ricevuto {n} risposte in {window}, il massimo per una persona. Chiedi di nuovo tra {wait}.",
        "nl": "U hebt in {window} {n} antwoorden gekregen, het maximum voor één persoon. Vraag het over {wait} opnieuw.",
        "zh": "您在{window}内已收到{n}条回复，已达每人上限。请在{wait}后再问。",
        "ja": "{window}で{n}件の回答を受け取りました。1人あたりの上限です。{wait}後にもう一度お尋ねください。",
        "ko": "{window} 동안 답변 {n}개를 받았습니다. 한 사람의 한도입니다. {wait} 후에 다시 물어보세요."},
    "answers_chat": {
        "en": "This chat has had {n} answers in {window}, the most one chat may get. Ask again in {wait}.",
        "fr": "Cette discussion a reçu {n} réponses en {window}, le maximum pour une discussion. Réessayez dans {wait}.",
        "id": "Obrolan ini sudah mendapat {n} jawaban dalam {window}, batas untuk satu obrolan. Tanyakan lagi dalam {wait}.",
        "de": "Dieser Chat hat in {window} {n} Antworten erhalten, das Maximum für einen Chat. Fragen Sie in {wait} erneut.",
        "es": "Este chat ha recibido {n} respuestas en {window}, el máximo para un chat. Vuelva a preguntar en {wait}.",
        "it": "Questa chat ha ricevuto {n} risposte in {window}, il massimo per una chat. Chiedi di nuovo tra {wait}.",
        "nl": "Deze chat heeft in {window} {n} antwoorden gekregen, het maximum voor één chat. Vraag het over {wait} opnieuw.",
        "zh": "此聊天在{window}内已收到{n}条回复，已达每个聊天的上限。请在{wait}后再问。",
        "ja": "このチャットは{window}で{n}件の回答を受け取りました。1チャットあたりの上限です。{wait}後にもう一度お尋ねください。",
        "ko": "이 채팅은 {window} 동안 답변 {n}개를 받았습니다. 한 채팅의 한도입니다. {wait} 후에 다시 물어보세요."},
    "not_yours": {
        "en": "Only the person who asked can continue this answer.",
        "fr": "Seule la personne qui a posé la question peut poursuivre cette réponse.",
        "id": "Hanya orang yang bertanya yang dapat melanjutkan jawaban ini.",
        "de": "Nur die Person, die gefragt hat, kann diese Antwort fortsetzen.",
        "es": "Solo la persona que preguntó puede continuar esta respuesta.",
        "it": "Solo chi ha fatto la domanda può continuare questa risposta.",
        "nl": "Alleen degene die de vraag stelde kan dit antwoord voortzetten.", "zh": "只有提问者才能继续此回答。",
        "ja": "質問した人だけがこの回答を続けられます。", "ko": "질문한 사람만 이 답변을 계속할 수 있습니다."},
    "continuing": {
        "en": "Continuing.", "fr": "Suite en cours.", "id": "Melanjutkan.", "de": "Wird fortgesetzt.",
        "es": "Continuando.", "it": "Continuo.", "nl": "Gaat verder.", "zh": "继续中。", "ja": "続けています。",
        "ko": "계속합니다."},
    # ── an approval request pressed (actions.Actions.decide)
    "no_request": {
        "en": "This request does not exist.", "fr": "Cette demande n’existe pas.", "id": "Permintaan ini tidak ada.",
        "de": "Diese Anfrage existiert nicht.", "es": "Esta solicitud no existe.", "it": "Questa richiesta non esiste.",
        "nl": "Dit verzoek bestaat niet.", "zh": "此请求不存在。", "ja": "このリクエストは存在しません。",
        "ko": "이 요청은 존재하지 않습니다."},
    "owner_only": {
        "en": "Only the owner can approve this.", "fr": "Seul le propriétaire peut approuver ceci.",
        "id": "Hanya pemilik yang dapat menyetujui ini.", "de": "Nur der Eigentümer kann dies genehmigen.",
        "es": "Solo el propietario puede aprobar esto.", "it": "Solo il proprietario può approvarlo.",
        "nl": "Alleen de eigenaar kan dit goedkeuren.", "zh": "只有业主可以批准。", "ja": "オーナーのみ承認できます。",
        "ko": "소유자만 승인할 수 있습니다."},
    "cannot_approve": {
        "en": "You cannot approve this.", "fr": "Vous ne pouvez pas approuver ceci.",
        "id": "Anda tidak dapat menyetujui ini.", "de": "Sie können dies nicht genehmigen.",
        "es": "No puede aprobar esto.", "it": "Non puoi approvarlo.", "nl": "U kunt dit niet goedkeuren.",
        "zh": "您无法批准此请求。", "ja": "これを承認することはできません。", "ko": "이 요청을 승인할 수 없습니다."},
    "refused": {
        "en": "Refused.", "fr": "Refusé.", "id": "Ditolak.", "de": "Abgelehnt.", "es": "Rechazado.", "it": "Rifiutato.",
        "nl": "Geweigerd.", "zh": "已拒绝。", "ja": "拒否しました。", "ko": "거부됨."},
    "blocked": {
        "en": "Refused by the agent's rules.", "fr": "Refusé par les règles de l’agent.",
        "id": "Ditolak oleh aturan agen.", "de": "Von den Regeln des Agenten abgelehnt.",
        "es": "Rechazado por las reglas del agente.", "it": "Rifiutato dalle regole dell’agente.",
        "nl": "Geweigerd door de regels van de agent.", "zh": "已被助手的规则拒绝。",
        "ja": "エージェントのルールにより拒否されました。", "ko": "에이전트 규칙에 의해 거부됨."},
    "done": {
        "en": "Done.", "fr": "Fait.", "id": "Selesai.", "de": "Erledigt.", "es": "Hecho.", "it": "Fatto.",
        "nl": "Gedaan.", "zh": "已完成。", "ja": "完了しました。", "ko": "완료."},
    "on_its_way": {
        "en": "Approved: on its way.", "fr": "Approuvé: en cours.", "id": "Disetujui: sedang berjalan.",
        "de": "Genehmigt: unterwegs.", "es": "Aprobado: en curso.", "it": "Approvato: in corso.",
        "nl": "Goedgekeurd: onderweg.", "zh": "已批准：正在执行。", "ja": "承認済み：実行中です。", "ko": "승인됨: 진행 중."},
    "villa_refused": {
        "en": "The villa's system refused it.", "fr": "Le système de la villa l’a refusé.",
        "id": "Sistem vila menolaknya.", "de": "Das System der Villa hat es abgelehnt.",
        "es": "El sistema de la villa lo rechazó.", "it": "Il sistema della villa l’ha rifiutato.",
        "nl": "Het systeem van de villa weigerde het.", "zh": "别墅系统拒绝了此操作。", "ja": "ヴィラのシステムが拒否しました。",
        "ko": "빌라 시스템이 거부했습니다."},
    "unconfirmed": {
        "en": "Sent, not confirmed.", "fr": "Envoyé, non confirmé.", "id": "Terkirim, belum dikonfirmasi.",
        "de": "Gesendet, nicht bestätigt.", "es": "Enviado, sin confirmar.", "it": "Inviato, non confermato.",
        "nl": "Verzonden, niet bevestigd.", "zh": "已发送，未确认。", "ja": "送信済み、未確認です。", "ko": "전송됨, 확인되지 않음."},
    # ── a request pressed once it is past waiting: its state's answer (approvals.STATES)
    "still_waiting": {
        "en": "Still waiting.", "fr": "Toujours en attente.", "id": "Masih menunggu.", "de": "Wartet noch.",
        "es": "Todavía en espera.", "it": "Ancora in attesa.", "nl": "Wacht nog.", "zh": "仍在等待。", "ja": "まだ待機中です。",
        "ko": "아직 대기 중."},
    "already_approved": {
        "en": "Already approved.", "fr": "Déjà approuvé.", "id": "Sudah disetujui.", "de": "Bereits genehmigt.",
        "es": "Ya aprobado.", "it": "Già approvato.", "nl": "Al goedgekeurd.", "zh": "已批准。", "ja": "承認済みです。",
        "ko": "이미 승인됨."},
    "already_moving": {
        "en": "Already approved: on its way.", "fr": "Déjà approuvé: en cours.", "id": "Sudah disetujui: sedang berjalan.",
        "de": "Bereits genehmigt: unterwegs.", "es": "Ya aprobado: en curso.", "it": "Già approvato: in corso.",
        "nl": "Al goedgekeurd: onderweg.", "zh": "已批准：正在执行。", "ja": "承認済み：実行中です。", "ko": "이미 승인됨: 진행 중."},
    "already_done": {
        "en": "Already approved and done.", "fr": "Déjà approuvé et fait.", "id": "Sudah disetujui dan selesai.",
        "de": "Bereits genehmigt und erledigt.", "es": "Ya aprobado y hecho.", "it": "Già approvato e fatto.",
        "nl": "Al goedgekeurd en gedaan.", "zh": "已批准并完成。", "ja": "承認済みで完了しています。", "ko": "이미 승인되어 완료됨."},
    "already_failed": {
        "en": "Already approved; it did not happen.", "fr": "Déjà approuvé; cela ne s’est pas fait.",
        "id": "Sudah disetujui; tidak terjadi.", "de": "Bereits genehmigt; es ist nicht passiert.",
        "es": "Ya aprobado; no se llevó a cabo.", "it": "Già approvato; non è avvenuto.",
        "nl": "Al goedgekeurd; het is niet gebeurd.", "zh": "已批准；但未执行成功。", "ja": "承認済みですが、実行されませんでした。",
        "ko": "이미 승인됨; 실행되지 않았습니다."},
    "no_longer": {
        "en": "No longer allowed.", "fr": "Plus autorisé.", "id": "Tidak diizinkan lagi.", "de": "Nicht mehr erlaubt.",
        "es": "Ya no está permitido.", "it": "Non più consentito.", "nl": "Niet meer toegestaan.", "zh": "已不再允许。",
        "ja": "許可されなくなりました。", "ko": "더 이상 허용되지 않음."},
    "already_refused": {
        "en": "Already refused.", "fr": "Déjà refusé.", "id": "Sudah ditolak.", "de": "Bereits abgelehnt.",
        "es": "Ya rechazado.", "it": "Già rifiutato.", "nl": "Al geweigerd.", "zh": "已拒绝。", "ja": "拒否済みです。",
        "ko": "이미 거부됨."},
    "expired": {
        "en": "Expired. Ask again.", "fr": "Expiré. Redemandez.", "id": "Kedaluwarsa. Minta lagi.",
        "de": "Abgelaufen. Bitte erneut fragen.", "es": "Caducado. Pídalo de nuevo.", "it": "Scaduto. Chiedi di nuovo.",
        "nl": "Verlopen. Vraag het opnieuw.", "zh": "已过期。请重新请求。", "ja": "期限切れです。もう一度依頼してください。",
        "ko": "만료됨. 다시 요청하세요."},
    "withdrawn": {
        "en": "Withdrawn: someone came home.", "fr": "Retiré: quelqu’un est rentré.", "id": "Ditarik: seseorang pulang.",
        "de": "Zurückgezogen: jemand ist nach Hause gekommen.", "es": "Retirado: alguien llegó a casa.",
        "it": "Ritirato: qualcuno è tornato a casa.", "nl": "Ingetrokken: iemand kwam thuis.", "zh": "已撤回：有人回家了。",
        "ja": "取り下げ：誰かが帰宅しました。", "ko": "철회됨: 누군가 귀가했습니다."},
    "undelivered": {
        "en": "Never delivered.", "fr": "Jamais remis.", "id": "Tidak pernah terkirim.", "de": "Nie zugestellt.",
        "es": "Nunca entregado.", "it": "Mai consegnato.", "nl": "Nooit afgeleverd.", "zh": "从未送达。",
        "ja": "配信されませんでした。", "ko": "전달되지 않음."},
    # ── a fault offered by the AI (fault_offers.FaultOffers.press): the notice, then the line under the message
    "fault_none": {
        "en": "No fault created.", "fr": "Aucune panne créée.", "id": "Kerusakan tidak dibuat.",
        "de": "Keine Störung erstellt.", "es": "No se creó ninguna avería.", "it": "Nessun guasto creato.",
        "nl": "Geen storing aangemaakt.", "zh": "未创建故障。", "ja": "故障は作成されませんでした。", "ko": "고장이 생성되지 않았습니다."},
    "fault_failed": {
        "en": "The VESTA Kiosk did not record it. Try again in a moment.",
        "fr": "Le VESTA Kiosk ne l’a pas enregistrée. Réessayez dans un instant.",
        "id": "VESTA Kiosk tidak mencatatnya. Coba lagi sebentar lagi.",
        "de": "Der VESTA Kiosk hat sie nicht gespeichert. Versuchen Sie es gleich noch einmal.",
        "es": "El VESTA Kiosk no la registró. Inténtelo de nuevo en un momento.",
        "it": "Il VESTA Kiosk non l’ha registrato. Riprova tra un momento.",
        "nl": "De VESTA Kiosk heeft het niet vastgelegd. Probeer het zo opnieuw.", "zh": "VESTA Kiosk 未能记录。请稍后重试。",
        "ja": "VESTA Kioskに記録されませんでした。少し後でもう一度お試しください。",
        "ko": "VESTA Kiosk에 기록되지 않았습니다. 잠시 후 다시 시도하세요."},
    "fault_created": {
        "en": "Fault created.", "fr": "Panne créée.", "id": "Kerusakan dibuat.", "de": "Störung erstellt.",
        "es": "Avería creada.", "it": "Guasto creato.", "nl": "Storing aangemaakt.", "zh": "已创建故障。",
        "ja": "故障を作成しました。", "ko": "고장이 생성되었습니다."},
    "fault_declined_line": {
        "en": "No fault created: declined by {name}.", "fr": "Aucune panne créée: refusée par {name}.",
        "id": "Kerusakan tidak dibuat: ditolak oleh {name}.", "de": "Keine Störung erstellt: abgelehnt von {name}.",
        "es": "No se creó ninguna avería: rechazada por {name}.", "it": "Nessun guasto creato: rifiutato da {name}.",
        "nl": "Geen storing aangemaakt: geweigerd door {name}.", "zh": "未创建故障：{name} 已拒绝。",
        "ja": "故障は作成されませんでした：{name}が辞退しました。", "ko": "고장이 생성되지 않음: {name}이(가) 거절함."},
    # {role}: a role ("fm"), written as the role's setting names it in the answer's language (`press_answer`)
    "fault_created_line": {
        "en": "Fault created for the {role} by {name}: {title}",
        "fr": "Panne créée pour le {role} par {name}: {title}", "id": "Kerusakan dibuat untuk {role} oleh {name}: {title}",
        "de": "Störung für den {role} erstellt von {name}: {title}", "es": "Avería creada para el {role} por {name}: {title}",
        "it": "Guasto creato per il {role} da {name}: {title}", "nl": "Storing aangemaakt voor de {role} door {name}: {title}",
        "zh": "{name} 已为{role}创建故障：{title}", "ja": "{name}が{role}向けに故障を作成しました：{title}",
        "ko": "{name}이(가) {role}용 고장을 생성함: {title}"},
    # ── a question offered to a command (command_offers.CommandOffers)
    "started": {
        "en": "Already started.", "fr": "Déjà lancé.", "id": "Sudah dimulai.", "de": "Bereits gestartet.",
        "es": "Ya iniciado.", "it": "Già avviato.", "nl": "Al gestart.", "zh": "已开始。", "ja": "開始済みです。",
        "ko": "이미 시작됨."},
    "too_old": {
        "en": "This button is too old now: nothing was started. Ask your question again.",
        "fr": "Ce bouton est trop ancien: rien n’a été lancé. Posez à nouveau votre question.",
        "id": "Tombol ini sudah terlalu lama: tidak ada yang dimulai. Ajukan pertanyaan Anda lagi.",
        "de": "Diese Schaltfläche ist zu alt: nichts wurde gestartet. Stellen Sie Ihre Frage erneut.",
        "es": "Este botón es demasiado antiguo: no se inició nada. Vuelva a hacer su pregunta.",
        "it": "Questo pulsante è troppo vecchio: non è stato avviato nulla. Fai di nuovo la tua domanda.",
        "nl": "Deze knop is te oud: er is niets gestart. Stel uw vraag opnieuw.",
        "zh": "此按钮已过旧：未开始任何操作。请重新提问。", "ja": "このボタンは古すぎます：何も開始されていません。もう一度質問してください。",
        "ko": "이 버튼은 너무 오래되었습니다: 아무것도 시작되지 않았습니다. 질문을 다시 하세요."},
    "skill_gone": {
        "en": "The {skill} skill is not available on this villa now.",
        "fr": "La compétence {skill} n’est pas disponible sur cette villa pour le moment.",
        "id": "Skill {skill} tidak tersedia di vila ini sekarang.",
        "de": "Der Skill {skill} ist auf dieser Villa gerade nicht verfügbar.",
        "es": "La skill {skill} no está disponible en esta villa ahora.",
        "it": "La skill {skill} non è disponibile in questa villa ora.",
        "nl": "De skill {skill} is nu niet beschikbaar op deze villa.", "zh": "{skill} 技能目前在此别墅不可用。",
        "ja": "{skill}スキルは現在このヴィラで利用できません。", "ko": "{skill} 스킬은 현재 이 빌라에서 사용할 수 없습니다."},
    "cannot_start": {
        "en": "You cannot start /{command} here.", "fr": "Vous ne pouvez pas lancer /{command} ici.",
        "id": "Anda tidak dapat memulai /{command} di sini.", "de": "Sie können /{command} hier nicht starten.",
        "es": "No puede iniciar /{command} aquí.", "it": "Non puoi avviare /{command} qui.",
        "nl": "U kunt /{command} hier niet starten.", "zh": "您不能在此启动 /{command}。", "ja": "ここでは/{command}を開始できません。",
        "ko": "여기서는 /{command}을(를) 시작할 수 없습니다."},
    # ── a report's button, pressed while the AI cannot answer (app._press_report, ai_jobs.AiJobs.start_without_ai):
    # the notice, and the pressed message's line. {where}: the setting's place on the page, as it is named there
    "report_off": {
        "en": "Starting a report from a chat is not switched on for you here ({where}).",
        "fr": "Lancer un rapport depuis une discussion n’est pas activé pour vous ici ({where}).",
        "id": "Memulai laporan dari obrolan tidak diaktifkan untuk Anda di sini ({where}).",
        "de": "Einen Bericht aus einem Chat zu starten ist hier für Sie nicht eingeschaltet ({where}).",
        "es": "Iniciar un informe desde un chat no está activado para usted aquí ({where}).",
        "it": "Avviare un report da una chat non è attivato per te qui ({where}).",
        "nl": "Een rapport starten vanuit een chat is hier niet voor u ingeschakeld ({where}).",
        "zh": "此处未为您开启从聊天中启动报告（{where}）。", "ja": "ここではチャットからレポートを開始する機能があなたに有効になっていません（{where}）。",
        "ko": "여기서는 채팅에서 보고서를 시작하는 기능이 켜져 있지 않습니다 ({where})."},
    # the same refusal, told to the AI about the person who asked: English, its prompt's language
    "report_off_them": {"en": "Starting a report from a chat is not switched on for this person here ({where})."},
    "report_no_ai": {
        "en": "This report cannot be made without the AI.", "fr": "Ce rapport ne peut pas être fait sans l’IA.",
        "id": "Laporan ini tidak dapat dibuat tanpa AI.", "de": "Dieser Bericht kann ohne die KI nicht erstellt werden.",
        "es": "Este informe no se puede hacer sin la IA.", "it": "Questo report non può essere fatto senza l’IA.",
        "nl": "Dit rapport kan niet zonder de AI worden gemaakt.", "zh": "没有 AI 无法生成此报告。",
        "ja": "このレポートは AI なしでは作成できません。", "ko": "이 보고서는 AI 없이 만들 수 없습니다."},
    "report_making": {
        "en": "Making the {button} without the AI, from its figures and charts: it will be sent here.",
        "fr": "{button} en cours sans l’IA, à partir de ses chiffres et graphiques: il sera envoyé ici.",
        "id": "{button} sedang dibuat tanpa AI, dari angka dan grafiknya: akan dikirim ke sini.",
        "de": "{button} wird ohne die KI aus seinen Zahlen und Diagrammen erstellt: er wird hierher gesendet.",
        "es": "Haciendo {button} sin la IA, a partir de sus cifras y gráficos: se enviará aquí.",
        "it": "{button} in preparazione senza l’IA, dai suoi dati e grafici: sarà inviato qui.",
        "nl": "{button} wordt zonder de AI gemaakt, uit de cijfers en grafieken: het wordt hierheen gestuurd.",
        "zh": "正在不使用 AI 根据数据和图表生成 {button}：将发送到这里。",
        "ja": "AI なしで数値とグラフから {button} を作成中：ここに送信されます。",
        "ko": "AI 없이 수치와 차트로 {button}을(를) 만드는 중: 여기로 전송됩니다."},
    "report_running": {
        "en": "The {name} report asked for here started at {at} and is still being made: its result will be sent here "
              "when it is ready.",
        "fr": "Le rapport {name} demandé ici a commencé le {at} et est encore en préparation: son résultat sera envoyé ici "
              "dès qu’il sera prêt.",
        "id": "Laporan {name} yang diminta di sini dimulai pada {at} dan masih dibuat: hasilnya akan dikirim ke sini "
              "setelah siap.",
        "de": "Der hier angeforderte Bericht {name} wurde am {at} gestartet und wird noch erstellt: sein Ergebnis wird "
              "hierher gesendet, sobald es fertig ist.",
        "es": "El informe {name} pedido aquí empezó el {at} y aún se está haciendo: su resultado se enviará aquí cuando "
              "esté listo.",
        "it": "Il report {name} chiesto qui è iniziato il {at} ed è ancora in preparazione: il risultato sarà inviato qui "
              "quando sarà pronto.",
        "nl": "Het hier gevraagde rapport {name} is op {at} gestart en wordt nog gemaakt: het resultaat wordt hierheen "
              "gestuurd zodra het klaar is.",
        "zh": "此处请求的 {name} 报告于 {at} 开始，仍在生成中：完成后结果将发送到这里。",
        "ja": "ここで依頼された {name} レポートは {at} に開始し、まだ作成中です：完成したら結果をここに送信します。",
        "ko": "여기서 요청한 {name} 보고서는 {at}에 시작되어 아직 만드는 중입니다: 준비되면 결과를 여기로 보냅니다."},
    "report_scheduled": {
        "en": "The {name} report scheduled at {at} is still being made: its result will be sent here when it is ready.",
        "fr": "Le rapport {name} prévu le {at} est encore en préparation: son résultat sera envoyé ici dès qu’il sera prêt.",
        "id": "Laporan {name} yang dijadwalkan pada {at} masih dibuat: hasilnya akan dikirim ke sini setelah siap.",
        "de": "Der für {at} geplante Bericht {name} wird noch erstellt: sein Ergebnis wird hierher gesendet, sobald es "
              "fertig ist.",
        "es": "El informe {name} programado para el {at} aún se está haciendo: su resultado se enviará aquí cuando esté "
              "listo.",
        "it": "Il report {name} programmato per il {at} è ancora in preparazione: il risultato sarà inviato qui quando "
              "sarà pronto.",
        "nl": "Het rapport {name} gepland op {at} wordt nog gemaakt: het resultaat wordt hierheen gestuurd zodra het "
              "klaar is.",
        "zh": "计划于 {at} 的 {name} 报告仍在生成中：完成后结果将发送到这里。",
        "ja": "{at} に予定された {name} レポートはまだ作成中です：完成したら結果をここに送信します。",
        "ko": "{at}에 예정된 {name} 보고서는 아직 만드는 중입니다: 준비되면 결과를 여기로 보냅니다."},
    # ── a visit's "All photos" (visit.Visits.album)
    "no_photo": {
        "en": "No photo of this visit can be read now.", "fr": "Aucune photo de cette visite ne peut être lue pour le moment.",
        "id": "Tidak ada foto kunjungan ini yang dapat dibaca sekarang.",
        "de": "Kein Foto dieses Besuchs kann gerade gelesen werden.",
        "es": "No se puede leer ninguna foto de esta visita ahora.",
        "it": "Nessuna foto di questa visita può essere letta ora.",
        "nl": "Er kan nu geen foto van dit bezoek worden gelezen.", "zh": "目前无法读取此次访问的照片。",
        "ja": "この訪問の写真は現在読み込めません。", "ko": "지금은 이 방문의 사진을 읽을 수 없습니다."},
    "photos": {
        "en": "{n} photos: sending.", "fr": "{n} photos: envoi en cours.", "id": "{n} foto: mengirim.",
        "de": "{n} Fotos: werden gesendet.", "es": "{n} fotos: enviando.", "it": "{n} foto: invio in corso.",
        "nl": "{n} foto's: worden verzonden.", "zh": "{n} 张照片：发送中。", "ja": "{n}枚の写真：送信中。", "ko": "사진 {n}장: 전송 중."},
    "photo": {
        "en": "1 photo: sending.", "fr": "1 photo: envoi en cours.", "id": "1 foto: mengirim.", "de": "1 Foto: wird gesendet.",
        "es": "1 foto: enviando.", "it": "1 foto: invio in corso.", "nl": "1 foto: wordt verzonden.", "zh": "1 张照片：发送中。",
        "ja": "1枚の写真：送信中。", "ko": "사진 1장: 전송 중."},
}

#: What a decided request says under its line in each language but English (approvals.STATES holds the English, written
#: by message_format.acted): its moment after status_words' own word for "on" ("le", "am"), so a card's Status shortens
#: it as every other moment (timeutil.status_moments). A state not here, and "blocked" (its reason is the rules',
#: English), read the whole line in English.
OUTCOMES: dict[str, dict[str, str]] = {
    "fr": {"approved": "Approuvé le {time} par {by}.", "refused": "Refusé le {time} par {by}. Rien n’a été fait.",
           "expired": "Expiré le {time}: rien n’a été fait.",
           "withdrawn": "Retiré le {time}: quelqu’un est rentré. Rien n’a été fait."},
    "id": {"approved": "Disetujui pada {time} oleh {by}.", "refused": "Ditolak pada {time} oleh {by}. Tidak ada yang dilakukan.",
           "expired": "Kedaluwarsa pada {time}: tidak ada yang dilakukan.",
           "withdrawn": "Ditarik pada {time}: seseorang pulang. Tidak ada yang dilakukan."},
    "de": {"approved": "Genehmigt am {time} von {by}.", "refused": "Abgelehnt am {time} von {by}. Nichts wurde getan.",
           "expired": "Abgelaufen am {time}: nichts wurde getan.",
           "withdrawn": "Zurückgezogen am {time}: jemand ist nach Hause gekommen. Nichts wurde getan."},
    "es": {"approved": "Aprobado el {time} por {by}.", "refused": "Rechazado el {time} por {by}. No se hizo nada.",
           "expired": "Caducado el {time}: no se hizo nada.",
           "withdrawn": "Retirado el {time}: alguien llegó a casa. No se hizo nada."},
    "it": {"approved": "Approvato il {time} da {by}.", "refused": "Rifiutato il {time} da {by}. Non è stato fatto nulla.",
           "expired": "Scaduto il {time}: non è stato fatto nulla.",
           "withdrawn": "Ritirato il {time}: qualcuno è tornato a casa. Non è stato fatto nulla."},
    "nl": {"approved": "Goedgekeurd op {time} door {by}.", "refused": "Geweigerd op {time} door {by}. Er is niets gedaan.",
           "expired": "Verlopen op {time}: er is niets gedaan.",
           "withdrawn": "Ingetrokken op {time}: iemand kwam thuis. Er is niets gedaan."},
    "zh": {"approved": "{time} 已批准，操作人：{by}。", "refused": "{time} 已拒绝，操作人：{by}。未执行任何操作。",
           "expired": "{time} 已过期：未执行任何操作。", "withdrawn": "{time} 已撤回：有人回家了。未执行任何操作。"},
    "ja": {"approved": "{time} 承認、操作者：{by}。", "refused": "{time} 拒否、操作者：{by}。何も実行されませんでした。",
           "expired": "{time} 期限切れ：何も実行されませんでした。", "withdrawn": "{time} 取り下げ：誰かが帰宅しました。何も実行されませんでした。"},
    "ko": {"approved": "{time} 승인됨, 처리자: {by}.", "refused": "{time} 거부됨, 처리자: {by}. 아무것도 실행되지 않았습니다.",
           "expired": "{time} 만료됨: 아무것도 실행되지 않았습니다.",
           "withdrawn": "{time} 철회됨: 누군가 귀가했습니다. 아무것도 실행되지 않았습니다."},
}
#: The states whose line is an approval's (approved, then on its way, done, not done, or its result lost at a restart).
_APPROVED_STATES = ("approved", "moving", "done", "failed", "unknown")


def press_answer(kind: str, lang: str = "en", **values) -> str:
    """The answer to a press in situation `kind`, in `lang` (a chat's language code), `values` filled in: "Déjà
    répondu.", "Fault created." A language the situation has no words for reads the whole answer in English. `role`: a
    role ("fm"), named as its setting names it (message_format.ROLE_WORDS) in English, as a card's Status names it
    (status_words.who) in the answer's other language — never typed in an answer."""
    said = ANSWERS[kind]
    lang = lang_of(lang) if lang_of(lang) in said else "en"
    if "role" in values:
        values["role"] = ROLE_WORDS[values["role"]].lower() if lang == "en" else who([values["role"]], lang)
    return said[lang].format(**values)


def has(kind: str, lang: str) -> bool:
    """Has situation `kind` its own words in `lang`? (else a caller keeps the whole line English, labels and all)."""
    return lang_of(lang) in ANSWERS[kind]


def offered(labels: list[str], lang: str = "en") -> str:
    """Labels as a `retired` answer names them: "Done or Need help", "Terminé ou Besoin d'aide"."""
    if len(labels) < 2:
        return "".join(labels)
    return ", ".join(labels[:-1]) + press_answer("or", lang) + labels[-1]


def outcome(state: str, lang: str, time: str, by: str = "") -> str | None:
    """What a decided request says under its line in `lang` ("Refusé le {time} par JM. Rien n'a été fait."), None where
    that language has no words for it (English then, the whole line: approvals.note)."""
    words = OUTCOMES.get(lang_of(lang), {})
    said = words.get("approved" if state in _APPROVED_STATES else state)
    if not said or ("{by}" in said and not by):
        return None
    return said.format(time=time, by=person(by, lang))


def outcomes(state: str, time: str, by: str = "") -> dict[str, str]:
    """`outcome` in every language that has it ({code: text}), English left out (approvals.note's)."""
    out = {}
    for lang in LANGS[1:]:
        said = outcome(state, lang, time, by)
        if said:
            out[lang] = said
    return out
