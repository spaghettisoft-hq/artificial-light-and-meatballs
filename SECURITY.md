# Security

**Please report a vulnerability in private:** [open a security advisory](https://github.com/spaghettisoft-hq/artificial-light-and-meatballs/security/advisories/new). Only the maintainers can see it. Please don't open a public issue or pull request for it.

It helps to say:

- what somebody could do with it, and what they need first
- how to see it happen, with the commit you tried
- your system, and whether it was the web app, the server, the worker or the desktop app

Leave out real API keys, personal media and other people's data. A made-up example is enough.

## What is supported

There are no releases yet, so fixes go to `main` and nowhere else.

## How the local server decides who gets in

It listens only on this machine, and answers only to this machine's names. Each start makes two new secrets: the director's, in a cookie of the app's window that no script can read, and the agents', in `data/session.json`, which only the same user can open. An agent's secret can never approve spending or do anything else that only the director does. [The contract](docs/protocol.md#requests) has all of it.

It doesn't protect against a program that already runs as the director's own user. That one can read their files, press their keys, and open the database.

A browser sends a cookie to every port of a machine. So another server on `127.0.0.1` could get to see the director's cookie if they open its page in the same browser that they opened ALM in. ALM's own window opens no address but ALM's.

## What matters most here

- Spending money without an approval, or twice for one approval
- Reaching the local server from another website, machine or person
- An agent acting as the director, or either of the server's two secrets in an address, a log or a file that others can read
- An agent getting at files, a shell or a project outside of what it was given
- Personal media, keys or paths leaving the machine
- Running code from a project file, a picture or a download
