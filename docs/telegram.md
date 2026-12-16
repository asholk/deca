# Your agents in Telegram

Caprock can message you in Telegram when a session needs you, and let you
answer from there: reply to a session's message and Caprock types it in. All
of it is free. Every message says which agent, project and session it is from:

```
🟠 Claude Code · caprock · Fix the cache test
✅ Finished
~/dev/caprock · main
4m · $0.62 · 12 tool calls
2 files changed: cache.go, cache_test.go
💬 The cache test was reading a stale fixture; fixed and green.
```

(An example message; the figures in it are made up.)

It works through **a bot you create yourself**. There is no Caprock server:
your computer talks to Telegram directly, asks it for your replies (nothing on
your computer accepts a connection), and it works wherever your phone has
Telegram — Wi-Fi, mobile data, another country.

| What                                   | Needs            |
| -------------------------------------- | ---------------- |
| Alerts: waiting for approval, finished | the alert ticked |
| Mute a session, `/mute`, `/unmute`     | nothing          |
| Open the session on your phone (link)  | phone access on  |
| Reply to a session to type into it     | two-way chat on  |
| Approve / Deny under a question        | two-way chat on  |
| `/sessions`, `/new`, `/stop`           | two-way chat on  |
| Forward messages to a session          | two-way chat on  |

## Set it up

Settings → **Telegram**.

The section shows one card with three numbered steps; each turns into a tick
when it is done.

1. **Copy the token.** Press **Open @BotFather** (or open `@BotFather` in
   Telegram), send `/mybots` and pick your bot — or `/newbot` for a new one,
   with a username ending in `bot` — then **API Token** → **Copy**.
2. **Paste it here.** Press **Paste** (it reads the clipboard; a whole token
   connects at once), or paste into the field and press **Connect**. The
   token looks like `123456789:AAH…`. Caprock asks Telegram whether it is
   real before keeping it; a wrong one is refused with Telegram's own reason
   and nothing is saved.
3. **Send this code to your bot.** Caprock shows a six-digit code and a
   button, **Open @yourbot**. On your phone, that button (or opening the bot
   and typing `/start 123456`) sends the code. Within a couple of seconds the
   card becomes one line, *Connected to @yourbot · alerts to <your name>*,
   with **Change bot**, **Pair again** and **Disconnect**. The code works for
   ten minutes, only from a private chat, and only once. Where the token is
   kept and what it is sent to is behind the **i** beside them.
4. **Choose what to hear.** Tick *When a session is waiting for approval*
   and/or *When a session has finished*, then **Send a test alert**. A
   finished turn whose last message asks you something says *Needs your
   answer*; one that asks nothing says *Finished*, unless you untick *Also
   when it asked nothing (Done)*. With neither ticked (and two-way chat off)
   the bot sends nothing and Caprock does not read its messages either; the
   section says so.
5. **Talk back.** Tick *Let my paired chat talk to sessions* in **Talk to
   your agents from Telegram**, just under. It is off until you turn it on.

Already used phone alerts with a chat id typed in by hand? It keeps working;
Settings says *alerts to a chat id typed in by hand*. Press **Pair again** to
switch to a paired chat.

## What you can do from Telegram

- **Reply to a message** (swipe it, or long-press → Reply) and type. Caprock
  types your text into that session and presses Enter; a 👍 on your message
  means it went in. The answer comes back in the same chat as soon as the
  agent's turn ends — straight away, not after the alert's one-minute wait —
  for an hour after you last wrote to it.
- **Approve / Deny** appear under *Needs approval* when the session is one
  Caprock started and only one question is waiting. They answer the way the
  app's card does: Caprock reads the menu on the session's screen and presses
  the option's key. When several questions are waiting, answer in Caprock.
- **`/sessions`** lists the live sessions, numbered, each with whose it is and
  what it is doing. Tap a number to talk to that one.
- **`/start`** opens the keyboard with the session picker and **Status**.
  The Telegram command menu contains **/start** and **/stop**.
- **`/open`** opens a private session picker and returns the selected agent's
  reply to your request in Telegram.
- **`/new <project> <first message>`**, e.g. `/new caprock fix the flaky test`,
  starts Claude Code in that project (a few letters of the name are enough),
  in your default mode. If your default is Bypass, the bot asks first: *Start
  in Bypass*, *Ask first instead* or *Cancel*.
- **`/stop`** asks for confirmation before stopping the selected owned
  session. Reply to a session message or use `/stop <number>` to name
  a different one.
- **`/mute`** as a reply, `/mute 2`, or **Mute this session** under any
  message: that session sends nothing more. `/mute all` silences everything;
  `/unmute` undoes it.
- **`/help`** lists all of this.

## Use the session picker

On a self-hosted holder with live loading enabled,
`CAPROCK_TELEGRAM_MINIAPP_MENU_ONLY=1` leaves one native **Console** button
beside the message field. The bot removes an existing custom reply
keyboard when switching modes. The button is called *Pult* in Russian.

When the holder uses `CAPROCK_TELEGRAM_PERSISTENT_MENU=1`, the menu
appears automatically as a native reply keyboard in the paired chat.
Telegram shows it when its normal typing keyboard is hidden. Picking a
session opens the normal composer for text, dictation and attachments.
The bot restores the menu when the task is accepted, cancelled or expires.
Use **/start** to bring it back at any time.

In persistent keyboard mode with live loading, **Choose a session** on
the keyboard and **Sessions** beside the message field both open the
Mini App directly. Fullscreen is available from the picker button on supported Telegram clients.
In the fallback setup, send
**/open** in your paired private chat to request a picker button. Pick a
running session and send the task as text, dictation or attachments.
**Cancel** on the selection card clears an accidental choice. While you
add material, the bot keeps the session and computer above your task and
moves the collection card below your latest addition. The card tallies text,
files and voice notes. **Confirm** sends them together. **Cancel** on the
collection card clears the task being collected. Commands
stay separate from the task. You can add up to 24 messages, including up to
16 files, with 10 MiB per file and 20 MiB in total. The selection and card
expire after ten minutes without further input. Replies to the confirmation
or a result can also start a task for the same session.

Attachments confirmed for a selected work session are saved under
`telegram-materials/private-…/` in its working directory on that session's
computer. The prompt includes each saved file's path. This also applies when
the private forwarded-message picker chooses an existing work session. The
default Alfred conversation and standalone chats use the daemon's paste
folder.

**Status** beside the Mini App chat composer asks that session for a brief
progress report. **/status** asks the most recently selected session.
Caprock returns the report to the paired Telegram chat. The grayscale
picker groups sessions in expanded sections by computer and shows a badge for
the main agent, the count of active subagents and the longest
observed duration among them, when available.
Use **Previous sessions** and **Next sessions** to browse the live picker.
If the next page fails to load, the current list stays visible and you can retry.
When browsing a conversation, **Latest messages** returns to the recent page.
Draft text is kept while you return to the same entry in the open picker.

After confirmation, the bot replaces the collection card with a receipt
that names the session and computer, distinguishes dispatch from queueing,
and replies to the latest item. It adds a thumbs-up to that item. If sending
fails, the error appears on the collection card. Your messages and files
remain in the chat.

The selection identifies the session to the bot. On **Confirm**, Caprock
queues the message if the agent is busy. The daemon tracks the paired
reply destination outside the prompt for Claude Code and Codex. The agent's
final response comes back with its original wording, split across Telegram
messages if needed. [Telegram Rich HTML](https://core.telegram.org/bots/api#rich-html-style)
formats supported headings, code blocks and lists. Each reply
names the session and its computer and replies to the first message of the
task. If that message is gone, the result still arrives. If the agent
asks for permission, the bot shows the question in that thread. Supported
Claude questions include answer buttons. A question shown only in Codex's
terminal can be answered in the session. To get a
file, ask for it in your request and the agent can use
`send_telegram_file` with the Caprock MCP server connected.

The daemon waits for the main Claude Code or Codex turn to complete before
forwarding its answer. Progress updates, continuing Stop hooks and interrupted
turns with no final answer do not produce a final reply. A session attached to
a Nexus topic can also post its completed answer there when the turn was
started in its terminal.

Turn on **Let my paired chat talk to sessions** in Caprock Settings →
Telegram. The picker only accepts selections from the paired Telegram user
in their private chat. A fresh **/open** replaces the previous picker. The
page at `m.caprock.dev` is static. Its short-lived snapshot of session titles,
projects and states comes from the bot button's URL fragment on the
legacy picker. The web
host receives the page request without that fragment. The bot keeps the
actual session IDs on the computer running its daemon.

The picker also lists sessions on linked computers that reach the bot holder,
send through it, and have two-way chat enabled. The holder must be able to
reach them in return. A session's computer name appears in the picker. The
prompt, any attached audio, and the result travel through the encrypted
Caprock link. A computer that is offline cannot receive a new request.
Files requested from an agent on a linked computer go through the holder.
The link accepts files up to 32 MiB. Direct uploads use Telegram's 50 MB limit.

To serve the picker yourself, publish the page, scripts, styles and icon assets from
`ui/public-remote/telegram-sessions/` together over HTTPS and set
`CAPROCK_TELEGRAM_MINI_APP_URL` on the holder to the page's full HTTPS URL.
Set `CAPROCK_TELEGRAM_LANGUAGE=ru` on the holder for Russian picker text,
command descriptions and bot controls in the paired chat.

For direct launch from the permanent keyboard, set
`CAPROCK_TELEGRAM_MINI_APP_LIVE=1` on the holder. Proxy
`POST /telegram-sessions/launch` and `GET` and `HEAD` on
`/telegram-sessions/media` from the Mini App's HTTPS origin to the daemon's
loopback listener, preserving the public Host. Serve the static
page at `/telegram-sessions/`. The keyboard carries a signed read grant
in the URL fragment. It is valid for up to 24 hours, is replaced with
the keyboard and is invalidated on re-pairing. The page uses it to read
session labels and states. The keyboard's selection arrives as a Telegram
service message. The chat menu instead authenticates with signed Telegram
launch data so the paired user can submit directly. The holder verifies that
signature, the paired user and its age before accepting a selection nonce.
Set `CAPROCK_TELEGRAM_SESSION_ICON` to a custom emoji identifier for the
keyboard's session button when the bot can use custom emoji in keyboards.

Tap a running session's row to read its conversation. The framed checkmark
beside the row and **Choose session** inside the chat open the task composer.
Older messages are available above the latest prompts and replies.

**Session files** separates a media gallery from the list of documents.
Tap a supported file to preview it inside the Mini App. The viewer supports
images, video, audio, text, and previews of Word document text. PDF preview
uses the viewer available in the Telegram client's web view. The image
viewer supports zoom buttons, double-tap and pinch.
**Download** opens Telegram's download confirmation on supported clients.
Older clients offer **Save through browser**, with a note about the browser's
downloads. A preview never starts a download.
Clients that support file sharing can use **Open in app** to choose an
application in the operating system. Browsers with a native save picker also
offer **Save to folder**. Open an existing source file or reveal its folder
from the DECA desktop app on the computer that holds the file.
During a staged upgrade, older source daemons can still list and preview
recent images and videos. Documents and file sizes require the updated
source daemon.

Files go over the encrypted computer link to the user's self-hosted holder.
The holder keeps a private copy for preview and download and clears it after
the session has been closed for 24 hours.
Turning off the source computer alone does not count as closing a session.
The list and chat show the session's current state in a colored English
badge. The surface colors follow the Telegram light or dark theme.
The chat also has a text field. Sending from the keyboard Mini
App closes it, and Telegram's paired service message delivers the task.
The bot posts a receipt naming the session and computer and showing whether
the task was sent or queued. Receipts and results can be copied in Telegram.
Reply-keyboard buttons with private launch grants use Telegram's protection.
The text field works with dictation from the device's keyboard. Recorded local
paths and attachment references are grouped under technical details.
Codex file citations have a card with the file name and a **Copy path**
action. Files already available to the session can be downloaded from their
attachments. Ordinary web links open on tap. Loopback and private-network
addresses have a copy action and a note about where they are reachable.
Browse previews in the gallery with the arrows or a swipe.

**Copy message text** puts readable message text on the clipboard. Use the
reference or technical details to copy a path or local address individually.
When the client blocks clipboard access, the Mini App opens a selectable field.

**Forward message** prepares the displayed text for the paired Telegram
user. Telegram's share dialog lets that user choose a chat and confirm.
The message includes its source session and attachment names. Private media
URLs and the technical details are kept out of the prepared message. When
a reply includes a Codex file citation or a local address, the Mini App offers
a cleaned copy rather than including those references in a prepared share.
Older clients can copy the same text.

Set `CAPROCK_TELEGRAM_TECHNICAL_VOICE=alfred` on a self-hosted holder to
sign bot notices as Alfred. The holder seeds its SQLite database with 25
variants per configured event and language and picks one for each notice.
It preserves existing variants on restart. Session answers retain their
session attribution.

## Use a group topic for a project

Create a Telegram supergroup, turn on **Topics**, then add the paired bot as
an administrator with **Manage Topics**. Keep **Let my paired chat talk to
sessions** enabled on the computer running the bot. A project's manager can
run there or on a linked computer that already talks through the bot.
Workers must run on the computer holding the bot.

After the bot confirms delivery in a linked group topic, the manager's first
public Codex or Claude reply appears as a separate reply to the request. The
normal final answer follows when it adds new text. A final answer that is
also the first reply appears once.

- Send `/sessions` in the paired private chat to get each session's number.
  `/project <session ID or number> <topic name>` in the group creates a topic
  and assigns the session as its manager. For a manager on a linked computer,
  use its session ID or unique one-word session name.
- In an existing topic, including General, `/project_manager <session ID, number, or unique session name>`
  links or replaces the manager. For example, `/project_manager [NEXUS] General`
  in the group's built-in General topic links the running session there.
  Topic and message IDs are scoped to their group. `/project_worker <session ID or number>`
  links another session and shares its new final replies with topic members.
- Write text or reply to a message in the topic. Alfred acknowledges receipt
  in one line and distinguishes an accepted, queued or failed delivery. It
  gives the manager the quoted message and its originating session, when
  known. The manager can delegate through Caprock's usual approval flow.
  The bot posts the answer as a reply in the topic, with no source header.
- A linked manager or worker also posts new final assistant replies from
  turns started in the terminal or desktop. The topic receives the question
  when an owned session asks for input. Recognized single-choice Claude Code
  and Codex questions have answer buttons. If a Claude Code question visibly
  offers the Other field, reply to that question to enter a different answer.
  Other dialogs stay available in the terminal, with a session link when
  phone access is configured. Only the paired account can answer a question.
  Replacing a topic's manager makes the older buttons unusable.
- Use `/project_new <project>` to start a manager on the bot's computer, or
  `/project_new <computer> | <project>` to choose a linked computer in the
  group. In a linked topic, `/project_new <project>` starts its replacement
  on the manager's computer. `/project_resume` resumes a manager interrupted
  by shutdown. `/project_rename <name>` renames the topic and its binding.
- `/project_unworker <session ID or number>` removes a worker from the topic.
  `/project_unlink` disconnects the topic. Only the paired account can issue
  these commands or send a topic message to the manager. Everyone in the
  topic can read the replies published there. The bot stores the bindings
  in its SQLite database. DECA reads them through the linked daemon and
  can start a manager or explicitly publish a message to its topic.

- `/history` posts a **Session history** link for the current manager. The
  Mini App shows only that session after verifying the paired Telegram
  account. A bot with a Main Mini App opens it through `startapp`. Otherwise
  the button opens the private bot chat, which supplies the history button.

An authorized request in a linked topic can continue its existing manager
after the agent exits normally, keeping the session ID and conversation.

When the paired user sends a document, photo, voice note, audio or video
file in a linked topic, the bot saves it in `telegram-materials/` under the
manager session's working folder, including while its terminal is stopped.
The same applies to a file with no caption.
File names are made portable and the original message has its own subfolder.
The manager receives the project-relative path with the owner's caption.
A linked manager on another computer receives the file over the existing
authenticated computer link. Both daemons need to support this route.

A self-hosted holder can set `CAPROCK_TELEGRAM_API` to an official Telegram
Bot API server running in local mode on a loopback address. Set
`CAPROCK_TELEGRAM_BOT_FILE_ROOT` to that server's absolute file root and
give the holder access to it. Telegram returns absolute paths inside that
directory. A linked computer receives large topic materials through an
authenticated stream. The materials endpoint reports the active file size
limit, up to 4 GiB when the local server is configured.

DECA can list materials received by the bot for the exact linked session and
restore a missing file by its Telegram message ID. It requests a fresh Bot
API download only for a recorded file. Restoring leaves any modified copy
alone. Files outside the index can be forwarded into the linked topic. The
hosted [Telegram Bot API download limit](https://core.telegram.org/bots/api#getfile)
applies.

A manager can share a short decision, progress update, or verification result
in its linked topic using the existing `POST /v1/telegram/nexus/message`
route with its session ID and public text. The paired
owner controls bot commands and interactive inputs. Use the paired private
Alfred session to authorize changes to Alfred and its service. A session used
by private Alfred cannot be linked as a forum manager or worker.

A message from the paired owner in a linked Nexus topic can reopen its
interrupted or idle-ended manager on the bound computer before delivery.
The original session ID, working directory and Telegram topic are kept.
An unused Codex manager starts under the same Caprock ID and gets its
first Codex thread when the owner sends a message. The private Alfred
binding follows the same rule and never redirects to a different
conversation when a saved binding cannot be restored. An intentional stop,
an offline computer, or a missing workspace is not bypassed. A launch
does not send a prompt: the original request still uses the message
queue, and the bot reports if it could not deliver it.

During an active Claude Code turn, an owner message can go straight to an
empty Claude composer using its immediate-send shortcut. Claude may move
backgroundable work aside or interrupt generation to receive the new text.
Permission dialogs, unanswered questions and occupied composers still hold
the message in the queue. Codex and Mini App drafts keep their usual flow.

## Keep a Nexus backlog

The bot holder stores the paired account’s backlog once for all linked
computers. Each item is a note for later review and never enters the task
queue automatically.

Run these commands from a terminal on a computer that is linked to the bot
holder. The same commands are available under the `deca-daemon` executable
when DECA owns the runtime.

```sh
caprock nexus backlog list --query "task export"
caprock nexus backlog add "Export task history" --project "DECA" --detail "Include checked results and artifact links."
caprock nexus backlog list --query BL-1
```

Search first using the terms that describe the proposed work. The server
returns the existing stable ID when the normalized project and title match.
The list matches every search term against the title, project or details and
can also match a full backlog ID. If a list page has `next_before`, pass it
to `--before` to see the next page. A duplicate leaves the original entry
intact and returns `created: false`. Use a user request to turn a recorded
idea into its own task.

## Use Alfred in the private chat

Set `telegram_alfred_computer` to an already linked computer's name or ID on
the bot holder. Set `telegram_alfred_workspace` to Alfred's dedicated
absolute folder on that computer. The work computer must already send
through the holder. In the first private conversation Alfred asks the
owner to choose a model and approve starting his session. Subsequent tasks
go to that same session. Alfred uses masculine forms when referring to himself
in Russian. His card acknowledges the owner's message with a short line such
as “One moment, sir.” The wording stays in place while he works. When an
early public reply arrives, Alfred adds it to the card. The final answer
arrives in full as a reply in the chat. An identical early and final reply
appears once.
While the task is waiting in the queue, tap **Edit task** and reply with the new text, or tap
**Remove task** to take it out of the queue. Editing keeps the attachments.
Alfred can find sessions through Caprock MCP and request a hand-over through
the usual approval flow. After approval, Alfred waits for the receiving
session's first reply and includes it in his private hand-over confirmation.

If the worker is unreachable or delivery is unconfirmed, tap **Retry** on
the task card. Alfred checks the original request before resending its text
and attachments. If the worker cannot tell whether the task started, Alfred
shows that state on the card. Retry is available for seven days, for up to
100 saved tasks.

Use `/status` for the worker connection, Alfred's current work, the queue
and confirmed Telegram delivery. Use Telegram's Reply action to attach
the earlier message as context for a new instruction. To give Alfred an
instruction about a forward, reply to that forward. Alfred keeps the
forwarded author separate from the owner's instruction. Photos and files
sent as one Telegram album arrive as one task with the album's caption.

If Telegram returns messages that the Alfred bot missed during a disconnect,
the bot collects them in `/missed`. The owner can resume individual tasks
or clear them from the list. The missed list also retains complete albums.
The bot waits for the owner's selection before dispatching recovered tasks.

The paired account can run three direct DECA project commands in private:
`/projects` lists registered project names and IDs, `/project_create <absolute
parent folder> | <name>` creates and registers a folder, and `/project_rename
<ID> | <name>` changes a project's displayed name. These commands use the
same project service as the desktop and work without starting a model.

With private Alfred enabled, the Console is read-only. History and file
downloads are available there, and tasks are sent in the private chat.

## Set a Nexus group photo

Use the typed group photo route from the owner's computer. The chat must
already have a Nexus binding for this paired bot. If the computer sends
through a linked holder, it must manage at least one linked topic in the
group. The bot and the paired Telegram user must both have permission to
change the group's information. The holder sends the image bytes to Telegram
for the selected group and retains no copy. Telegram requires a multipart
upload for [`setChatPhoto`](https://core.telegram.org/bots/api#setchatphoto).

Send the owner's local runtime credential as the bearer on both requests:

- `GET /v1/telegram/nexus/chat-photo?chat_id=<negative numeric chat ID>` returns
  both membership roles when available, `can_set_chat_photo` and the size limit.
- `POST /v1/telegram/nexus/chat-photo?chat_id=<negative numeric chat ID>` takes
  the raw bytes of one PNG or JPEG up to 10 MiB and returns `{"set":true}`.

`GET /v1/telegram/bot-capabilities` reports the configured bot's group
and privacy settings, inline, business and Mini App capabilities, private
topic settings, webhook presence and Telegram's pending update count.
This read uses the local runtime credential and follows the configured
holder. Group permissions come from the group photo access check.
See the [Bot API coverage matrix](telegram-bot-api.md) for what each layer verifies.

## Send a Telegram message to a session

Forward a message to your bot — or several at once: text, a photo, a link,
a file, a voice note — and it goes to an agent (with *Let my paired chat
talk to sessions* on).

1. **Forward.** Select one or more messages anywhere in Telegram, forward
   them to your bot. A photo, file or voice note you send it yourself counts
   too. The bot waits until you stop (about two seconds), then asks once:
   *Where to? (3 messages, 1 photo)*.
2. **Add your own words (optional).** Type them before you tap — or in the
   forward's comment field. They go first.
3. **Pick where.** The buttons list the sessions Caprock started that are
   running: waiting for you first, then working, then the rest (*● Fix the
   cache test · 2h ago*), up to six. Or
   **+ New chat** to start a new chat with it (it appears in Chats on your
   phone and computer; in Bypass the bot asks first), or **Cancel**.
4. **It goes as one message.** Your words, then each forwarded message as a
   quote with who wrote it (*Forwarded from Alice*, or *Forwarded message*
   when Telegram hides the sender) and its text. Photos and files are saved
   where pasted files go (10 MB at most) and named by their path, so the
   agent can open them. A voice note is saved as an audio file and marked
   *not transcribed* — Caprock does not transcribe it.
5. **Busy is fine.** If the agent is working, the message waits in the
   session's queue and goes in when its turn ends: the bot says *⏳ … is
   busy — will send when it finishes*, then *✓ Sent*. In Caprock the
   message shows as yours, with a small *from Telegram* under it.

**Reply here** under the question is off by default. Turn it on and the
agent's answer to that message comes back to Telegram when it finishes (up
to 3,000 characters, with *Open on phone* when phone access is on); the
choice is remembered for next time. Off, the answer stays in Caprock.

**Only sessions Caprock started can be typed into.** A session you started
in your own terminal is watched — you get its alerts — but Caprock never types
into a process it did not start. A reply to one answers *I can only watch this
one*; continue it in Caprock to talk to it from Telegram.

## One bot for all your computers

Telegram lets one computer at a time read a bot, so you set the bot up on one
computer — the one that is on the most, a Mac mini at home, say — and your
other computers send through it:

1. Link the computers first (Settings → Computers, see
   [machines.md](machines.md)) on the computer that will send: it must reach
   the one with the bot.
2. On that computer, Settings → Telegram lists the computers it reaches that
   have a bot. Press **Send through Mac mini**.

From then on its alerts and questions reach the same chat, each with a first
line saying which computer it is from (*🖥 MacBook*). Approve, Deny, Mute and
your replies go back to the computer that asked, which acts on them with its
own settings: answering from Telegram needs *Let my paired chat talk to
sessions* on **that** computer. `/sessions`, `/new` and `/stop` still
reach only the computer that has the bot.

**When the computer with the bot is asleep or offline**, nothing is lost:
the messages wait on the computer that sent them (at most 200, none older
than a day) and go out when it is back, marked as late. Settings → Telegram
on the sending computer says how many wait and why.

**To move the bot** to the computer you are on — no new bot, no new pairing
code — press **Make this computer the holder** (or **Move the bot here**).
The old computer forgets the bot, the chat stays paired, and the chat hears
that the bot moved. If the old computer reaches the new one, it starts
sending through it by itself.

What crosses between your computers goes through your machine-to-machine
link, end-to-end encrypted: the relay in between cannot read it. Moving the
bot carries its token the same way.

## What is sent to Telegram

Telegram can read everything the bot sends. That is:

- **Alerts:** the agent, project and session title; the folder and branch;
  for a question, the tool and the command, file, URL or question it is about
  (up to 100 characters); for a finished run, how long it took, what it cost,
  how many tool calls, which files changed and the first line of the reply
  (a switch turns that line off); a link to the session when phone access is
  on.
- **When you talk to a session:** its replies, up to 3,000
  characters. Code blocks are replaced by a line like *[go, 12 lines]* unless
  you tick *Send code blocks in replies*. Tool output is never sent.
- **`/sessions`:** each live session's header and state.
- **`/open`:** the picker carries session labels and states. A task sent to
  the selected session asks for its final response as text, including code.
- **Project topics:** the topic name you enter, linked session labels and
  their final replies are sent to the topic you explicitly connect. Text and
  replies you post there are passed to its manager.
- **Forwards:** the *Where to?* question with your running sessions' names
  and states, then what happened (*✓ Sent to …*). The answer to a forward
  only when you turned *Reply here* on. A forwarded photo, file or voice
  note is downloaded from Telegram to your computer; nothing is uploaded.
- **A private module's messages** (only with an admin key and a module
  installed): the module's name on the first line, then the text and the
  button labels the module wrote, to your paired chat and no other. A button
  you press or a reply you type to such a message goes back into that
  module's own data on your computer, never to a session. `/mute all` holds
  module messages back too.

Nothing is sent until you set up a bot and switch something on. Caprock reads
updates from Telegram only while there is something to answer — during
pairing, while alerts or two-way chat are on, or for a day after a module
sent a message you can answer.

## Security

- **One paired account.** Pairing happens in a private chat. That account can
  also explicitly connect a forum topic for a project. Other accounts in
  the group cannot control sessions or change the topic binding.
- **The token** is stored on your computer in Caprock's data folder, readable
  only by you (`config.json`, mode `0600`). It is never shown again (Settings
  shows `••••••` and its last four characters), never written to the log, and
  sent nowhere but `api.telegram.org`.
- **Bot API requests stay on the configured origin.** A redirect to a
  different host or scheme cannot carry message or file bytes there.
- **A switch for control.** Typing into sessions needs the switch, which is
  off by default. **Disconnect** forgets the token,
  the chat and everything the bridge learned.
- **Old messages are not replayed.** A message sent while Caprock was not
  running is skipped rather than typed into a session that has moved on.
- If you think the token leaked: in `@BotFather`, `/revoke` it, then paste
  the new one into Settings.

## Troubleshooting

- **"Telegram does not recognise this token."** Copy the token again from
  BotFather — the whole line, including the part before the colon.
- **The code does nothing.** It must come from a private chat with *your*
  bot, within ten minutes. Press **Pair again** for a new code.
- **"Conflict: terminated by other getUpdates request".** Something else is
  reading this bot's messages — a second Caprock on another computer, or a
  webhook another tool set. Use one bot per computer.
- **No alerts arrive.** Check the switches, press **Send a test alert**, and
  read the last error under it. A muted session or `/mute all` sends nothing;
  `/unmute` in the chat. Saving a new token, or pairing a new chat, clears
  the last error — it was about the old one — and the line reads *Saved. Send
  a test alert to check it reaches you.* until an alert is tried.
- **A reply got "Two-way chat is off".** Tick *Let my paired chat talk to
  sessions* in Settings.
- **The Open on phone button is missing.** It appears only when phone access
  is on (Settings → Open Caprock on your phone); the link opens only on a
  phone that can reach your computer (the same Wi-Fi, or Tailscale).

How it is built, and why: [ADR-047](../.ai/08-decisions.md), and the contract
in [.ai/03-contracts.md](../.ai/03-contracts.md).
## Send a file from a session

Ask the agent to send a named file to your Telegram. With the Caprock MCP
server connected, the agent can use `send_telegram_file`. You can also
choose **Send to my Telegram** on the file in Caprock Chat.

The file must be in the session's working folder. The bot paired on that
computer sends the original file, with its filename, as a Telegram document
up to 50 MB. Telegram receives the file bytes. Delivery is reported as
successful when Telegram accepts the upload.
