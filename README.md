# Crupier

**One window for all your Claude Code conversations. It deals each message to the right chat, and puts what needs you first.**

> [!WARNING]
> **Alpha, in active development.** Crupier is made to run locally, on your own computer and for one person. It is not production software: do not put it on a server or share it on a network. Things can break or change without notice.

You use one chat for five things, or five chats for one thing, and lose the thread. Crupier reads the sessions you already have and puts them on a dashboard of blocks you can drag, stack, resize and close.

- **Chat.** Every conversation as a single one: what you said, and in one line how it went. Press that line to read the answer. Type a message: if it clearly belongs to one conversation, it goes there. If it mixes topics, the place is not clear, that conversation has grown expensive or little quota is left, Crupier shows you where each part would go, you check it, then send. Each part can use a different model and effort. If a conversation has grown expensive, Crupier says so and offers to go on in a new one, taking along the last question and answer. Click a title to see only that topic. Under the message box, how much of your plan is used.
- **Files.** Paste, drop or pick images, PDF, Excel or anything else, and look at them before and after sending. Images sent from other apps show too. A file that an answer names by its full path can be opened and downloaded under it.
- **Conversations.** Sorted by attention: *Needs you* (a question, an error, a missing permission, a turn cut halfway), *Working*, *To review* and *Done*. Repeated runs of an automation share one card. A muted topic comes back only when it needs you.
- **Graph.** A globe of stars you can turn: how conversations, tasks, projects and systems (Notion, Jira, git, a browser…) relate, and what that suggests: what spent the most, chats that carry too much context, repeated runs that add up, two chats changing the same files. *Analyse* writes the question for a model and leaves it for you to send.
- **Environments.** Open conversations by environment (Orca, Claude app, automations, terminal, scripts). The filter in the settings hides whole environments everywhere; a dot on the gear tells you it is on.
- **Usage.** Tokens per day, per project and per chat, and how full the context of each chat is.
- **Tasks.** Your Notion boards as numbers. Pick one to list its tasks, and start a chat from any of them.
- **Automations.** The next and last run of your [Orca](https://github.com/stablyai/orca) automations, and a button to create one in a folder of Orca. If you are not sure what to put in the form, it leaves a chat written, where Claude asks you what is missing.
- **Settings.** The gear at the bottom left: which blocks and environments you see, light or dark, four themes, text size, typeface and colours. They are kept in the browser.
- **Terminal.** Real shells, up to four. A conversation can be resumed in one, with everything Claude Code offers there.

It works with sessions started in a terminal, an IDE or another app, as long as they are stored in `~/.claude`. The interface is in English or Spanish, following your browser.

## Run it

You need Node 20 or later and [Claude Code](https://code.claude.com/docs), signed in. Used on macOS; the tests also pass on Linux.

```sh
git clone https://github.com/dimc26/crupier.git
cd crupier
npm install
node server.js
```

Open the link it prints. Keep it private: whoever has it can run Claude and a terminal on your computer. More in [SECURITY.md](SECURITY.md).

| Variable | Default | |
|---|---|---|
| `CRUPIER_PORT` | `4517` | Port, on `127.0.0.1` only |
| `CRUPIER_DAYS` | `7` | How far back to look for sessions |

### Notion tasks

Connect Notion in your claude.ai settings, then list your boards in `~/.crupier/config.json`. `id` is the data source id; the other values are the names of your columns. Only `name`, `id`, `title` and `status` are required.

```json
{
  "notion": [
    {
      "name": "Work", "id": "00000000-0000-0000-0000-000000000000",
      "title": "Task", "status": "Status", "project": "Project", "priority": "Priority", "due": "Due date",
      "done": ["Done", "Discarded"]
    }
  ]
}
```

## Good to know

- **With [Orca](https://github.com/stablyai/orca), everything happens in Orca.** A message to one of its chats goes to that chat, which answers with its own model. New topics open as chats there, where Claude can ask you for permission. So do replies to conversations that Orca has no chat for: they go on in a new one, with the last question and answer and the path of the full history. This covers the folders open in Orca and those inside them. While a chat is working, a message can wait in the queue or be sent now. Once it is in the queue, only Orca can bring it forward.
- **Files you attach** are copied to `~/.crupier/files` and Claude opens them from there. They are not deleted on their own. Office files are previewed with macOS, first page only.
- **Sessions open elsewhere.** Two programs writing to one session would tangle it, so a reply from Crupier continues in a copy and the original stays as it was. 
- **Permissions.** Replies run with `claude -p` and your own Claude Code settings. Nobody can be asked for permission there: a tool you have not allowed is refused, and the card tells you. If your settings skip permission prompts, so do these replies.
- **What it costs.** Crupier never calls a model on its own: conversations, statuses, summaries, token counts and quota are read from your computer. Three things do, and only when you press them. Refreshing the Notion tasks makes one small call to Haiku per board. Splitting a message makes one small call, to Haiku unless you pick another model, with your message and your topic titles and folders. Replies cost what they always do.
- **Privacy.** Crupier has no server, account or telemetry. It never edits your transcripts itself. What it adds (done, muted, titles, the last tasks read, your access key) is in `~/.crupier/state.json`.
- **Quota.** It comes from Orca if you use it. Otherwise it shows up after the first message you send from Crupier.
- **Transcripts are not a public format.** A Claude Code update can change them. The parsing is in `lib.js` and `usage.js`.
- **The graph is literal.** A conversation is linked to a task only if it names its page or ticket key, and to a file only if Claude's edit tools changed it.

## Limits

- A question is a reply that ends by asking something. There is no AI behind it, so it can miss one or flag a courtesy.
- It does not yet learn from what you open or ignore.
- Tasks are read-only: their status is changed in Notion.
- Outside Orca, one reply at a time per conversation: there is no queue.

## Develop

`npm test` runs everything, with a stand-in for `claude`. There is no build step. The only dependencies are the block layout (dockview) and the terminal (xterm.js, node-pty).

Pull requests are welcome: open them against `develop`. The owner reviews and approves each one before it is merged.

## License

[MIT](LICENSE).

Crupier is an independent project. It is not affiliated with or endorsed by Anthropic, Orca or Notion. Their names belong to them.
