---
name: use-alm
description: Make things in ALM, the director's film studio, through its MCP tools. Use when asked to write or change a script, address the director's notes, plan or price shots, or make a cut in ALM, or when given an ALM project link.
---

# Use ALM

ALM holds the director's films. Your edits show up in their app at once under your name. They can undo each one with one key, and so can you.

## Get in

If you have ALM's tools already, skip this.

ALM has to be running. It then keeps `session.json` in its data folder: `~/Library/Application Support/spaghettisoft/alm/data/` on a Mac, `%LOCALAPPDATA%\spaghettisoft\alm\data\` on Windows and `~/.local/share/spaghettisoft/alm/data/` on Linux. `ALM_SESSION_FILE` names another one.

- The tools are at `<origin>/mcp`, over streamable HTTP. Send `Authorization: Bearer <agent>` with every request, and your name in `X-ALM-Agent`. `origin` and `agent` are in the file.
- Both are new each time ALM starts. After a 401 or a lost connection, read the file again.
- `agent` is a secret. Read it from the file when you need it. Don't print it, or put it in a link, a command line, a log or a file of your own.
- It makes you an agent, whatever else you send. What only the director does stays theirs, so ask them.

## Start

1. Take the project id from the link. It is the UUID after `/p/`. Without a link, use `list_projects` or `find`.
2. Call `read_project`. It shows every scene and line with an `id` and a `rev`. Call `read_scene` before you change a scene.
3. Pass the `rev` you read when you change something. If ALM says somebody edited it since, read their words before you decide.

## Address their notes

1. `list_notes` shows the ones waiting. Drafts are not yours until they send them.
2. Set one to `working` with `update_note` before you start.
3. Make the change. Put edits that answer one note in one `edit_script` call.
4. Set it to `done` with one sentence on what changed, and pass the `changeId`. If you can't do it, set it to `failed` and say why.

## Treat their words with care

- Offer a rewrite with `add_alternates`. Change a line only when they asked for that change.
- An approved scene is locked. Leave it alone, and use `add_note` if it needs work.
- Say what you could not judge. You can't hear a mix or tell whether a joke lands.

## Paid takes

1. Plan with `propose_shot`. Name everyone in the picture in `characterIds`.
2. Look at `list_takes` first. Don't pay twice for the same mistake.
3. Price it with `start_job` type `quote`. Check `job_status` until it has prices.
4. Call `request_spending`. If `read_project` shows an approval for that provider with enough left, pass its `approvalId`. Otherwise give a cap and one sentence on what they get, and tell them it waits for them. Then stop. Only they can say yes, and the takes start by themselves.
5. Never replace a take whose money is `unknown`. It may already be paid for.

## Finish

Tell them what changed, with the link the tool gave you, and what still waits for them.
