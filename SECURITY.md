# Security

**Please report a vulnerability in private:** [open a security advisory](https://github.com/spaghettisoft-hq/artificial-light-and-meatballs/security/advisories/new). Only the maintainers can see it. Please don't open a public issue or pull request for it.

It helps to say:

- what somebody could do with it, and what they need first
- how to see it happen, with the commit you tried
- your system, and whether it was the web app, the server, the worker or the desktop app

Leave out real API keys, personal media and other people's data. A made-up example is enough.

## What is supported

There are no releases yet, so fixes go to `main` and nowhere else.

## What matters most here

- Spending money without an approval, or twice for one approval
- Reaching the local server from another website, machine or person
- An agent getting at files, a shell or a project outside of what it was given
- Personal media, keys or paths leaving the machine
- Running code from a project file, a picture or a download
