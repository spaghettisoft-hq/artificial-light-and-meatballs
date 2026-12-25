ALM DIAGNOSTICS

Open and inspect these files before attaching them to a public issue.

ALM made this ZIP because you asked for it, and sent it nowhere. It is only on
this computer until you attach it somewhere.

WHAT IS IN IT

  system.json      ALM's version, the operating system and the kind of processor
  tools.json       Which of ALM's own tools and models are installed. A model
                   that you added is only called "custom"
  database.json    Whether the database is whole, its size, how many things of
                   each kind it has, and how old the backups are
  providers.json   Which services are connected, and how each was when ALM last
                   looked
  jobs.json        How many jobs of each type there are, and how they ended
  logs/            What ALM did in the last 7 days: when, which part of the code,
                   and what kind of error. Jobs are called job-1, job-2 and so on
  redaction.json   How often something was taken out, by which rule, and which
                   files were left out as a whole

WHAT IS NEVER IN IT

  Your films: titles, scripts, prompts, characters, notes, voice memos, pictures,
  sound, and the names of your files
  API keys, passwords, session tokens, and what a service said about your account
  Your login, the names of your folders, and what your computer is called

HOW THAT IS DONE

  ALM writes these files from a short list of numbers and states that are safe to
  share. Then it looks for keys, addresses and folders, and takes them out. Last
  it reads each finished file once more. If anything about you or this computer
  is still in one, the whole file is left out, and redaction.json says which.
