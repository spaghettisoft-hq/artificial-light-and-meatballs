# Experience

How ALM should feel, and the bar every screen is judged against. `docs/product-intent.md` says what it does. `DESIGN.md` owns the look.

## The one idea

**There is always a film.** From the first line the director types, Space plays the best version that exists right now. A line with no picture plays as a card with a scratch voice. A scene with a still plays the still with a slow move. A scene with a picked take plays the take. Nothing has to be rendered first.

So the rough cut, the storyboard and the final cut are one thing at different stages. They share one timeline, one player and one playhead. The rooms are lenses on that film. Changing rooms never loses the frame the director is on.

A film has five rooms, in the order it is made: `Script | Rough Cut | Produce | Edit | Publish`. Its story is Scene → Beat → Shot. A scene holds beats, and shots film them. These are the rooms that Track A of [the build plan](build-plan.md#6-post-m4-structural-overhaul-track-a--track-b) builds, so the app can still show the older ones until it is done.

## Jobs to be done

Friction is counted from the moment of intent. A step is any click, keypress or wait the director notices. Typing their own words does not count.

| When the director... | They want to... | Budget | How |
| --- | --- | --- | --- |
| opens ALM for the first time | have a film and change it | 1 step, then 1 click | The welcome screen shows the five rooms and Scene 1 of “Are You Eating?” (“Use this one”), or a picture of theirs. They click whatever matters in it, and the camera goes there while they watch. They change the line and hold it longer. All of that needs no account, no download and no model. "Skip onboarding" is on every step and keeps the film, and Settings leads back. |
| wants the rest of their first film | see it grow, without paying | 1 step, once somebody can write | Whoever is signed in on this computer is chosen already. Above the button it says who gets the words of the film and that the picture stays. Two scenes land after theirs, which stays as it is, and play at once. For a writer who can't draw, a closer look at their own picture stands in and says so. "Use sample scenes" loads the rest of “Are You Eating?” locally with no model, and "I'll write them" goes on without anybody. |
| wants one real take in it | know what it costs and what is sent | 3 clicks | "Get the price", and what leaves for it is written above it, or that nothing does because the price is worked out here. The question about the money has the very words that go out, and one yes sends them once. Other words need a new price, also for a question that was open before a reload. "Skip for now" is always there, and the rough cut is a film without it. After a reload the question is there again, and what was sent is only ever followed. |
| starts something new | begin in the right place | 1 step | The idea box asks what they are making first: Video / Film, Presentation, Image or Meme. Video / Film is chosen already, so an idea still takes one step. The project shows only the rooms it needs. A Brand Kit or a brief can come along right there. Neither has to, and both can come later. |
| has an idea in the shower | get it down before it is gone | 1 step | The idea box on Home has focus on load. Return captures a line, and in anything longer it makes a new one, where ⌘Return sends. `C` opens it from anywhere. Paste a link, image or clip and it attaches. Or press the microphone, or hold ⌥, and talk. Tapped twice, ⌥ stays on until the next tap. A draft shows under the box after each pause. The words land where they would type them when they let go, or at the end of a thought. |
| has a whole story in mind | write or tell it as it comes | 1 step to start | Past a few lines the box becomes a page of its own, with the caret and the words where they were. A page and a half with dialogue is at home there. A paste from a document comes in clean, and a long pause while they talk begins a new paragraph. One line says what the writers don't know about the product yet. "Start the writers" sends it, "Keep for later" keeps it, and Escape puts it aside on Home with its first lines. Later the film has the same page under Script. If they change the idea after the writers began, ALM asks once whether they should write again, and what they wrote stays. |
| has an idea and no script | come back to a script | 1 step | "Build it with ALM" is one of the two ways into Script, and capture takes it by itself. It starts the writers, unless they turn that off. They read along with three writers at one table of light, and the editor makes one script of it, in the same place. They can watch, change any line meanwhile, stop it, or walk away. Nothing moves them to another room. |
| has a script they like | see it | 1 step | "Move to Rough Cut" opens it when they are ready, and not before. The drawings fill in four at a time. They can change any line meanwhile, stop it, or walk away. |
| wants other takes on it | see how others would play it | 1 step | "3 drafts" in Script opens them side by side. `R` asks for another round. |
| likes parts of two pitches | keep the good lines | 1 per line | Click a line to keep it. "Write it" builds a new script from the pick and the kept lines, and they read it right there. |
| has the script already | see it as scenes, in their own words | 1 step | "I have a script" is the other way into Script. They upload a `.docx`, `.pdf`, `.fountain`, `.md` or `.txt`, or paste, type or dictate it. "Break it into scenes" finds the scenes, beats and shots. Every word stays exactly as they wrote it, and no writer touches it unless they ask. |
| hears a line that is off | fix it where they see it | 1 step | Click any line anywhere and type. Typing is saving. |
| cannot find the word | try many without losing any | 1 step | `Tab` on a line opens alternates. Arrow keys audition them in place. Rejects stay. |
| wants to know if the joke lands | watch it now | 1 key | Space, from any room. |
| needs a beat before the punchline | feel the timing | 1 drag | Drag the gap on the filmstrip, or press `,` and `.` to trim. It replays from two seconds before. |
| wants to see the film before they pay for it | look at it, not read it | 1 step | "Draw all" in Rough Cut. One free drawing for each scene lands on its card and in the film. |
| sees one drawing that is off | say so and look at the next one | Return, type or talk, Return | The last line of its card on the wall. They type, press its microphone, or hold ⌥ with the caret in it. On to stay, the microphone goes along to the next card they put the caret in. A note they said goes by itself once its last words are here, and they are on the next card by then. The crew changes that scene alone and draws it again. The drawing before it is one press away, and one undo takes back the words and the drawing. |
| wants to get the whole rough cut done | go through it one scene at a time | 1 step, then 1 key a scene | "Go through them" on the wall. One card fills the screen, with the picture, the words and the voices. They talk, type or draw on the picture, and the script changes while they do. Return presses the button that is lit: Ready, or "Make it again" once the picture has to change. The next card is there at once, whatever the crew still has to work out. A scene that was made again comes back at the end, with what they asked for and every revision. On a phone they draw with a finger, and push the card up for Ready, sideways for Later and down for Back. |
| has a script with people who don't exist yet | see them before a scene is drawn with them | 1 step for all, or 1 key each | The wall says whom ALM found, with pictures, and "Go with all" takes them as they are. "Meet them" shows one at a time, with three versions, who they are, how they talk and which scenes wait. They pick, talk and draw as on a scene's card. Return is Go. "Just an extra" lets somebody through, and "That's somebody I have" takes one of their cast. Nothing blocks: the other scenes are drawn meanwhile, and one that waits says for whom. |
| wants to know who and what is in the film | see everybody and every place | 1 step | Cast and Sets are in Rough Cut, next to the wall, with everybody and every place in this film. |
| wants another angle | see it from there | 2 steps | Press the camera on the card and pick how close, from where and how it moves. It is drawn when they close it. |
| wants to see a scene before it is drawn or shot | look at it in rough 3D, for nothing | 1 step, then 1 for each try | "3D Previs" next to "Stills", beside the stage. Whoever is in the scene stands there, in a room when it has one, and it plays in the film a few seconds later. They pick the size, the lens and the move, and "Film it again" shows it. What won't look right is said in a sentence, with what to do about it. "Use its frames as stills" puts a frame on each line. Going back to "Stills" takes nothing away. |
| wants stills that belong together | see one room from several sides | 1 step | "Draw stills from its frames", under the shot in 3D. The first still sets the room, the light and the people, and the others are drawn after it, one by one, each from its own frame in 3D. Draw the first one again and the others stay as they are. Their cards say that they are behind, and "Re-chain Still 2" draws that one again as a new take. |
| is about to shoot | know that nothing is wrong with the stills | 1 step, then 1 for each thing | "Check it before the shoot" in a scene, or "Check the stills" over the wall. It looks for black bars, the wrong shape, a camera in a wall, lines without a frame and stills that are behind, on this computer and for nothing. Each thing is one sentence with the one button that sees to it. With a vision model in Ollama or LM Studio, "Have Ollama look too" also says where a window moved or somebody changed clothes. An approved scene only says what is wrong, until it is set to Revise. |
| makes it for a phone | know that nothing gets covered | 1 step | The 9:16 safe zone goes over any picture in Rough Cut, and over the cut on the stage in Publish. It shows what is cropped and what the buttons of an app would cover. It is a guide, and never in the film. |
| has called every scene Ready | get the finished film | 1 step | Produce opens with one sentence, one number and what they have left: "18 shots, two takes for the four that matter most. 45 credits." One press buys exactly that. ALM shoots, tries a plain failure once more, picks the better takes, and puts the first cut together, also when they close it. Then it says "Your first cut is ready", and names only the shots that didn’t come out right. |
| wonders what a shot is made from | read it before paying | 1 step | Each shot in Produce shows how its card became a prompt, with the exact words, every picture, clip and voice that goes with them, and which provider gets it. Changing any of it makes a new version, with a new price. Any compatible provider allowed for the film's workspace can be chosen, and each one is a plugin. |
| wants a real performance | know the price, then forget it | 2 steps | Select shots, see the total, approve once. Takes land in place as they finish. |
| has four takes | pick the best | 1 key | Takes play in sync with the same audio. Keys 1 to 4 pick. |
| cuts the film | change it without leaving it | 1 step | Edit has four lenses on one cut: `Picture \| Sound \| Captions \| Review`. The frame stays where it is between them. |
| sees one clip that is off | have only that one again | 1 step, then 1 yes | "Regenerate clip" is on the clip in Edit. It says what will be sent and what it costs, and one yes with a cap buys exactly that. The new take lands in the shot's take picker to swap into the cut (making a new version if the cut was approved), and the one before is one press away. Nothing else changes. |
| sees one thing that is off in a good clip | fix that, for nothing | 1 step to open, 1 for each effect, 1 to apply | "Fix with Code ($0)" is on the clip in Edit, beside "Regenerate clip", and "Fix locally with GPU Post-FX ($0)" on a take in Produce, with the critic's note and the frames already in it. They turn on a color, a glow, soft steam, sparks, grain or a new logo, and see it at once on both sides of a line they can drag. "Apply as New Version" makes it on this computer while they go on. In Edit it takes the clip's place by itself, and one undo takes it back. When ALM loses a logo, it names the frames and asks for a pin there, and makes nothing until then. |
| wants to hear it from somebody else | know what doesn't work yet | 1 step | Review, in Edit, asks a panel of five critics. Each one watches the cut alone, and what they say is pinned to its frame. |
| sees something wrong | say so and move on | 1 key, type, Return | `N` pauses, pins the frame and focuses the note. Return saves it and resumes playback. |
| has left their notes | get them fixed | 1 step | "Send notes", in Review. Each one visibly moves to working, then done, with before and after. |
| wonders about the music | hear it another way right now | 1 key | Scores switch mid-scene with no gap. |
| has cuts that fall beside the beat | put them on it | 1 step | "Cut on the beat", under the music in Edit's Sound lens. ALM finds the beat on this computer, for nothing, in any track. The picture moves by a few frames, what is heard stays where it is, and one undo takes it back. "End on the beat" plays the music a little faster or slower instead, too little to hear. Without a clear beat nothing moves, and it says so. |
| needs a score or a door slam | have one without leaving the cut | 1 step to open, their words, then 1 | "Make music or a sound" in the same place, once a model for it is on this computer. It shows whatever that model can be told. What comes out waits in a list to be heard, and "Use it" or "Put it in here" is one step on the cut. |
| hears a line said the wrong way | say how | 1 step to open, 1 for each thing, then 1 | "Direct a voice" in a scene of Rough Cut, when the voice on this computer takes direction. The line gets the new sound by itself. To copy somebody's voice they pick a recording and say that the person agreed, and before that there is nothing to press. |
| is happy | ship it | 1 step | Once the cut is approved in Review, Publish is next. It says what it makes, checks the rights, and hands over the file. |
| wants it on every platform | have the right file for each | 1 step for each, then 1 | Publish has a preset for each platform, with its shape, its length and its safe zone. They move the picture in the frame on that version while it plays, leaving the approved cut untouched. One press exports everything they chose. The rights of every cut are checked first, and nothing is made while something is in the way of one of them, unless they leave that one out. |
| wants a Short out of it | have the best part alone | 2 steps | "Shorts and clips" in Publish offers parts of the film that work alone. They pick one or mark their own, and it becomes a version with its own framing. The film stays as it is. |
| wants a meme | make people laugh in two minutes | 3 steps | Drop a clip, pick one of three, copy. |
| gives a talk | rehearse without fiddling | 1 step | Full screen, clicker works, words are big. |
| looks for one film among hundreds | see it | 1 step | Projects is shelved by workspace, the latest work first. Type a few letters, or change a word in the sentence: "Memes for Whistle-Stop, last worked on first". With campaigns in the workspace, the sentence can name one too. |
| comes back tomorrow | pick up where they were | 0 steps | The app opens on the same project, room, frame and scroll. |

## Rules

1. **Instant.** Every read comes from local data. Every edit shows in the next frame and syncs behind. No spinner for anything the app already has. Skeletons only on a first load.
2. **Nothing is ever lost.** No Save button, no "are you sure". Everything undoes with Cmd+Z, including deletes and agent edits. The exceptions are spending and publishing, which ask once.
3. **One thing leads.** Each room has one dominant object and one primary action. If a screen needs a legend, redesign it. Secondary tools appear on hover, focus or selection.
4. **Work where the work is.** Edit in place. No modal for editing. A dialog is only for spending or publishing.
5. **Show, don't report.** A finished take fades into its slot in the film. There is no toast that says "Take complete".
6. **Say the next thing.** An empty state is one line and one action. A finished state offers the obvious next step, once.
7. **Plain words.** Real errors say what happened and what to do. No codes, no jargon, no exclamation marks.
8. **Keys for everything.** `?` shows them. Cmd+K finds anything and runs anything, and takes plain English for the crew.
9. **Never clever with their words.** Agents never replace text they are typing. Agent edits are marked, and one key puts their version back.

## Motion

Motion explains where things came from and went. It is never decoration that costs time.

- **Continuity.** A card on the wall grows into the stage when opened and shrinks back to its place. The film strip never remounts between rooms.
- **Springs, not curves.** Use the three shared springs in `apps/web/src/motion`: `snap` for controls, `glide` for panels and cards, `settle` for large moves. Nothing the director waits on lasts longer than 250 ms.
- **Weight.** A dragged card lifts, tilts slightly with velocity, and its neighbors make room before they let go.
- **Interruptible.** Any animation can be caught and reversed halfway.
- **Cheap.** Animate transform and opacity only. Hold 60 frames per second with 100 scenes, and 120 where the display allows.
- **Reduced motion** swaps movement for a short fade and loses no information.

## Delight, in the places that earn it

The interface is calm. These moments carry the personality. Each must be fast, skippable and rare enough to stay funny.

- **Launch.** The projector's reels turn, the beam sweeps on, and the app appears inside the light. Under one second, once per launch.
- **The house lights.** Screening mode dims the whole interface like a theater. Move the mouse and they come up.
- **The slate.** Approving a scene snaps a small clapper on its card.
- **Waiting is watching.** A running generation shows the meatball projector threading film, with real progress and a line of dry studio gossip. It never blocks anything.
- **The premiere.** Approving a final cut in Review rolls the title card, "Artificial Light and Meatballs presents", with the film's name in the beam.
- **Empty rooms** each get one piece of art and one dry line.

## Layout

- A slim rail on the left: Home, Projects, Library, Queue. It is icons until hovered. Projects is shelved by workspace, and a shelf's name opens the workspace: its projects, then its brand book. The book is the brand's own color, type and faces, and everything around it stays ALM's. A part nobody has filled in is one word in the sentence at its end, and never an empty heading. Its campaigns stand above its projects, and one line starts another. A campaign's page shows large what it says itself, and quietly what it takes.
- A project has a quiet top bar: title, rooms, crew. No other permanent chrome. What they are making decides the rooms:
  - **Video / Film:** `Script | Rough Cut | Produce | Edit | Publish`
  - **Presentation:** `Script | Rough Cut | Rehearse | Export`
  - **Image** and **Meme** are one room each.
- A room can have a few lenses on the same work, and never a second home for it. Rough Cut has `Wall | Outline | Shots`, and Edit has `Picture | Sound | Captions | Review`. The words are edited as a script only in Script, and a line anywhere else is that same line.
- An empty Script has two ways in, side by side and equally large: "I have a script" and "Build it with ALM".
- **The stage** holds the picture on neutral black. **The strip** under it is the whole film, to scale, always there, always scrubbable.
- Under or beside the strip is the room's own work: the script, the wall, the takes, the mix and the notes, or the files to publish.
- On a phone, the stage is on top, the strip under it, one column below, and thumb-sized controls at the bottom.

## The crew

The crew is ALM's own assistant. Cmd+K then a sentence, or the panel on the right. It knows the project, room, scene and frame on screen. It acts through the same tools as any agent, so its edits appear live, marked, and undo in one step. It can propose spending. It cannot approve it.

## How a screen passes

A reviewer who did not build it opens the real app at 390, 834, 1200 and 1728 pixels and answers:

1. Is the one job obvious in two seconds with no explanation?
2. Does it meet its step budget above?
3. Did anything jump, flash, reflow or lag?
4. Can one visible thing be removed? If so, remove it.
5. Would the director show this to a friend?
