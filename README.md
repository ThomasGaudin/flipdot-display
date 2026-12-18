# Flip-dot template

Use this template to make drawings and animations with p5.js, or turn a video into
moving flip dots. You only need to work on your sketch: the display is already set up.

## Open the template

You need Node.js installed on your computer (version 20.19 or newer).

1. Open the project folder in your code editor.
2. Open a terminal in that folder. The first time, run:

   npm install

3. Start the template:

   npm run dev

4. Open the local address shown in the terminal (http://localhost:5173). Leave the terminal running while
   you work. Press `Ctrl+C` in the terminal when you want to stop.

## Use the page

The screen on the left shows the dots. Drop a video or a p5 sketch (`.js`) on the
page, or choose one in the list on the right.

| Control             | What it does                                                                  |
| ------------------- | ----------------------------------------------------------------------------- |
| **take control of display** | One page at a time. Not ticked: nothing you do changes the display; your file and the options below play on your screen only. Ticked: your file and your options are sent to the display, and what you drop or choose next replaces what plays. If somebody else ticks it, you lose control. |
| **▷II**             | Pauses your screen; with control, pauses the display itself.                  |
| **◁ ▷**             | The one before or after in the list (after the last, the first again). With control it plays on the display, otherwise on your screen. |
| **files on the display** | The videos and sketches you sent and those of the project. Click a dot or a name to play it; the black dot shows the one that plays. **↑ ↓** (or drag it) changes the order and **×** removes it. For the files of the project, only your own list changes. |
| **invert**, **vertical flip**, **horizontal flip**, **threshold** | On at first; click to turn one off. With control they change the display. The flips only turn the panels (they hang upside down): the screen on the page stays the right way up. |
| **format**          | The display's format (`layouts` in [display.config.js](display.config.js): 3 × 3 is 84 × 42 dots, 4 × 4 is 112 × 42). Without control it changes your screen only, to try your file; with control it switches the display, and every page follows. |
| **flipdot effect**  | On: your screen shows the dots. Off: it shows the original picture of the file (yours, a library file, or one you sent; a file somebody else sent shows as flat dots, since it stays on the display computer). |
| **sound**           | Flip sounds (only on the display computer itself).                            |

### Sketches with hotkeys

Keys work in sketches (`keyPressed()`, `key`, `keyIsDown()`…). While you try a
sketch on your screen, it gets your keys as usual. With **take control of display**,
the keys you press on the page also go to the sketch on the display. Use the p5 2
key names: `key === UP_ARROW` (`'ArrowUp'`), not `keyCode === UP_ARROW`. The mouse is
not passed on to the display.

## Make your own sketch

All sketches are in [src/skect/](src/skect/). Create a new file there called
`my-sketch.js` and paste this example into it:

```js
function setup() {
  noStroke();
}

function draw() {
  background(0);
  fill(255);

  let x = width / 2 + (sin(millis() / 1000) * width) / 3;
  circle(x, height / 2, height / 3);
}
```

Save the file, then choose **My sketch** in the list on the right. Your changes
appear each time you save.

- `setup()` runs once when you select the sketch.
- `draw()` repeats to create the animation.
- `background(0)` clears the drawing to black; `fill(255)` draws in white.
- `width` and `height` are the size of the drawing area.
- `millis()` measures the time since the sketch started, in milliseconds.

Keep the `setup()` and `draw()` functions. You do not need to add `createCanvas()`,
imports, exports, or `p.` before drawing commands.

## Draw text

Add this inside `draw()`, after `background(0)`:

```js
fill(255);
textFont("Georgia");
textSize(height * 0.35);
textAlign(CENTER, CENTER);
text("HELLO", width / 2, height / 2);
```

## Play a video

Drop a video file on the page, or click **upload them**. To keep a
video in the template, copy it into [video/](video/) on the display computer; it
appears in the list of every page.

You can drop several videos at once: the first one plays and all of them are sent to
the display computer, which keeps them for you (see **Your files** below).

MP4, MOV and WebM work. If a file cannot play, the page says so. Videos loop until
someone sends something else, keep their proportions, and play without sound.

## Control the real display

The display is driven by the computer plugged into its USB adapters (the "display
computer"). It runs a small server: everybody on the same Wi-Fi opens its page, sees
what the panels show live and who sent it, and can send a sketch or a video. Whatever
is sent keeps playing even if the sender closes their page: the display computer
plays it itself (videos with ffmpeg, sketches in a hidden Chrome).

**On the display computer**, once:

1. Install Node.js (20.19 or newer), Google Chrome and ffmpeg (`brew install ffmpeg`).
2. Copy this project folder to it, without the `node_modules` folder.
3. Open a terminal in the folder and run `npm install`.

Then, every time:

1. Plug in the USB adapters and run `npm run dev` (or, for an installation that runs
   all day, `npm run build` once and then `npm start`).
2. The terminal lists each adapter as `connected` and shows a **Network** address,
   such as `http://192.168.1.20:5173`. If macOS asks whether Node may accept
   incoming connections, click **Allow**.

**On any computer or phone:** open that Network address. You can also use the display
computer's name, such as `http://display-mac.local:5173`.

- With **take control of display** ticked, the screen shows exactly the frames sent
  to the panels, and what you drop or choose plays on the display.
- **What is sent replaces what is playing**, right away. There is no waiting list.
  The sender of the replaced item sees a message on their page.
- Videos loop and sketches run until somebody sends something else (limits can be
  set with `sketchSeconds` and `videoMaxSeconds` in [display.config.js](display.config.js)).
- Before anything is sent, the **Time** sketch plays (see `queue.idle`).
- The options (flips, invert, threshold) are kept on the display computer, in
  `display.settings.json`. The orientation of the panels themselves (`mirror`, `flip`,
  `invert`) and the display size (`layout`) are set there too, by hand.
- Sketches and videos in [src/skect/](src/skect/) and [video/](video/) appear in the
  list of every page; saved changes show up without restarting.
- What you send is kept for you on the display computer: see **Your files** below.
- Do not run the old ECAL server at the same time: only one program can use the USB
  adapters.

The terminal shows what the display computer sees for each USB adapter:
`connected`, or why not (`not plugged in`…). Adapters are found automatically when
you plug them in.

Tests of the playback rules and the USB link: `npm test`.

### Your files

Everything you drop or upload, videos and p5 sketches alike, is sent to the display
computer, even without **take control of display** (sending does not change what the
display shows). It keeps your files for you and lists them under **files on
the display**, on your page only:

- **Only you** see and play them. You are recognised by your browser (a random key it
  keeps), not by your IP address, so you find your files again each time you open the
  page with the same browser, also after the display computer restarted. Another
  browser or a private window starts with an empty list.
- **Instant:** the display computer converts your videos to dots in advance and keeps
  them in memory (`cacheMB`), those of the people with the page open first. Sketches
  start at once in its player.
- **Sent once:** dropping a file you already sent (the same video, or a sketch with
  the same code) does not add it again. An edited sketch is added as a new file.
- **Order:** move a file with **↑ ↓**, or drag it. **◁ ▷** under the screen play the
  file before or after.
- **Remove** a file with **×**. If it is on the display, your next file plays instead
  (this needs control).
- When the disk is too full (`keepMB`, `keepFiles` in display.config.js), the files
  played longest ago are removed, whoever sent them.

### Add panels

The display sizes and USB adapters are set in [display.config.js](display.config.js).
The 112 × 42 layout already includes a 4th column of panels with addresses 19–24 and a
placeholder USB adapter named `CHANGE-ME`. When the panels are installed, check their
addresses and replace `CHANGE-ME` with the adapter's real name (run
`ls /dev/tty.usbserial*` with it plugged in). To add another size, copy a layout and
change its name and addresses.
