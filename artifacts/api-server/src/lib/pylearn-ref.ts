/**
 * PyLearn Library Reference
 *
 * SINGLE SOURCE OF TRUTH for the pylearn API.
 *
 * This file is used in two ways:
 *   1. Injected automatically into the AI system prompt of EVERY mode (chat, suggestion, agent;
 *      see lib/ai-prompt.ts) so the AI knows the correct imports and function signatures.
 *   2. Exposed via GET /api/admin/ai-library-ref for the admin "Library" tab
 *      — readable documentation for the teacher.
 *
 * MAINTENANCE: keep this in sync with python-modules/pylearn.py.
 * Whenever you add or change a function in pylearn.py, update this file.
 * Both the AI and the teacher docs update automatically.
 * pylearn-ref.test.ts fails when a public pylearn.py function or method is missing here.
 */

export const PYLEARN_LIBRARY_REFERENCE = `
# PyLearn Library Reference

Students always import from **pylearn**:

\`\`\`python
import pylearn
# or cherry-pick: from pylearn import scene, say, ask
\`\`\`

## All commands at a glance

| App | Commands |
|---|---|
| Terminal | \`print()\`, \`input()\` (plain Python) |
| Turtle drawing | \`pylearn.Turtle(width, height)\`, then \`t.forward\`, \`t.backward\`, \`t.left\`, \`t.right\`, \`t.goto\`, \`t.setheading\`, \`t.penup\`, \`t.pendown\`, \`t.pensize\`, \`t.pencolor\`, \`t.fillcolor\`, \`t.color\`, \`t.begin_fill\`, \`t.end_fill\`, \`t.circle\`, \`t.dot\`, \`t.write\`, \`t.bgcolor\`, \`t.grid\`, \`t.position\`, \`t.heading\`, \`t.clear\`, \`t.done\` |
| Charts | \`pylearn.Figure(title, height)\`, \`fig.line\`, \`fig.points\`, \`fig.bar\`, \`pylearn.show(fig)\` |
| Adventure | \`scene\`, \`say\`, \`ask\`, \`show_sprite\`, \`move_sprite\`, \`hide_sprite\`, \`show_text\`, \`clear_text\` |
| HTML | \`pylearn.show(html_string)\`, \`pylearn.display(html, mime="text/html")\` |
| Images | \`pylearn.display_image(filename)\` |

## Common wrong tips — never give these

- \`import turtle\`, \`turtle.Screen()\`, \`screen.mainloop()\`, \`turtle.done()\`: wrong. Use \`t = pylearn.Turtle()\` and \`t.done()\`.
- Turtle coordinates like in standard Python (0, 0 in the middle, y up, negative values): wrong. In PyLearn (0, 0) is the TOP-LEFT corner, y grows DOWNWARD, and the turtle starts in the centre (300, 200).
- \`t.speed()\` for animation, \`t.stamp()\`, \`t.onclick()\`, \`t.onkey()\`: not available (speed does nothing).
- \`matplotlib\`, \`numpy\`, \`pandas\`, \`pygame\`, \`tkinter\`, \`requests\`: not installed. Charts use \`pylearn.Figure\`.
- In an adventure, use \`say()\` and \`ask()\` for the story, not \`print()\` / \`input()\`: the scene is what the player looks at.
- \`scene()\` clears sprites AND the \`say()\` messages. Call \`say()\` after \`scene()\`, not before.
- JavaScript in HTML output (\`<script>\`, \`onclick\`, canvas games): it does not run. HTML output is a static box about 300 px high.
- Files that a program writes (e.g. a highscore file) are gone after the run.
- Turtle and adventure commands cannot be mixed in one program.

---

## Available libraries (IMPORTANT)

Student code runs in a sandbox. The ONLY things you may import are:

- **\`pylearn\`** — the library documented here (Turtle, Figure/charts, scenes, sprites, text).
- **The Python standard library** — e.g. \`math\`, \`random\`, \`time\`, \`datetime\`, \`statistics\`, \`itertools\`, \`json\`, \`re\`, \`string\`.

NO third-party packages are installed. \`numpy\`, \`pandas\`, \`matplotlib\`, \`plotly\`, \`requests\`, \`scipy\` and the like all raise \`ModuleNotFoundError\` — never import them. To draw or plot, use \`pylearn\` (\`Figure\` for charts, \`Turtle\` for drawing) and compute values with the \`math\` module in normal Python loops (e.g. \`math.sin(x)\`), not numpy arrays.

---

## Charts — pylearn.Figure (PREFERRED)

Build a chart with \`pylearn.Figure\`, add series with \`.line()\` / \`.points()\` / \`.bar()\`, then \`pylearn.show(fig)\`. No third-party package — compute the x/y values with plain Python and the \`math\` module:

\`\`\`python
import pylearn, math

xs = [i / 10 for i in range(0, 63)]      # 0 .. ~6.2

fig = pylearn.Figure(title="Sine and Cosine")
fig.line(xs, [math.sin(x) for x in xs], name="sin(x)")
fig.line(xs, [math.cos(x) for x in xs], name="cos(x)")
pylearn.show(fig)
\`\`\`

Figure methods:
- \`Figure(title="", height=300)\` — create a chart.
- \`.line(x, y, name=None)\` — a connected curve.
- \`.points(x, y, name=None)\` — separate dots (scatter).
- \`.bar(x, y, name=None)\` — bars.
- \`x\` and \`y\` are plain Python lists of equal length. Call the add-methods multiple times to overlay series on one chart.

### Advanced: raw Plotly JSON via display()

For trace types Figure doesn't wrap (pie, histogram, box, …) send raw Plotly JSON — still no third-party package:

\`\`\`python
pylearn.display({
    "data": [
        {"type": "pie",       "labels": ["A", "B"], "values": [3, 5]},
        {"type": "histogram", "x": [1, 1, 2, 3, 3, 3]},
    ],
    "layout": {"title": "My Chart", "height": 300}
}, mime="application/vnd.plotly+json")
\`\`\`
Supported types: bar, scatter, pie, histogram, box, and all standard Plotly types.

You can also pass an HTML string to \`pylearn.show("<b>hi</b>")\` for simple formatted output.

---

## Turtle Graphics

NOTE: Turtle and Adventure Scenes cannot be used in the same program — they use separate renderers.

\`\`\`python
t = pylearn.Turtle(width=600, height=400)  # canvas size (default 600×400)

# COORDINATE SYSTEM — critical, differs from standard Python turtle:
#   Origin (0, 0) is the TOP-LEFT corner.
#   x increases to the RIGHT, y increases DOWNWARD.
#   Canvas range: x: 0–width (0–600), y: 0–height (0–400).
#   Turtle starts at the CENTER: (300, 200) for the default 600×400 canvas.
#   NEVER use negative coordinates — they land off-screen.
#   Safe drawing area: x 20–580, y 20–380.
#
# Example — smiley face centred on a 600×400 canvas:
#   t.bgcolor("#00ff00")
#   t.penup(); t.goto(300, 250); t.pendown()   # bottom of face circle
#   t.fillcolor("#ff69b4"); t.begin_fill(); t.circle(80); t.end_fill()
#   t.penup(); t.goto(265, 195); t.pendown()
#   t.dot(16, "#000000")                        # left eye
#   t.penup(); t.goto(335, 195); t.pendown()
#   t.dot(16, "#000000")                        # right eye
#   t.done()

# Movement
t.forward(distance)       # move forward (pixels) — alias: t.fd(distance)
t.backward(distance)      # move backward        — alias: t.bk(distance), t.back(distance)
t.right(angle)            # turn right (degrees)  — alias: t.rt(angle)
t.left(angle)             # turn left (degrees)   — alias: t.lt(angle)
t.setheading(angle)       # set absolute heading (0=right, 90=down, 180=left, 270=up) — alias: t.seth(angle)
t.goto(x, y)              # jump to absolute pixel position (top-left origin, y-down) — alias: t.setpos(x, y)
t.setx(x); t.sety(y)      # change only x or only y
t.home()                  # back to the centre, facing right

# Pen control
t.penup()                 # lift pen — move without drawing  — alias: t.pu()
t.pendown()               # lower pen — draw as you move     — alias: t.pd()
t.pensize(width)          # line width in pixels (default 2) — alias: t.width(width)
t.pencolor("#ff0000")     # pen color — hex, name ("red", "light blue") or RGB (255, 0, 0)
t.fillcolor("#00ff00")    # fill color used by begin_fill/end_fill
t.color("#ff0000")              # set pen AND fill color
t.color("#ff0000", "#00ff00")   # set pen + fill color
t.color(255, 0, 0)              # RGB numbers work too
t.bgcolor("#0f172a")      # canvas background color (default white)
t.grid()                  # show a grid with x and y numbers under the drawing (off by default)

# Shapes
t.dot(size=5, color=None)       # filled dot at current position
t.circle(radius)                # full circle; centre is radius px to the turtle's LEFT
                                # (facing right → circle is ABOVE the turtle). Negative radius = other side.
t.circle(radius, extent=120)    # arc — extent is the angle swept in degrees (120 = one-third circle)
t.write("hello", font_size=16)  # text at current position
t.write("hi", align="center", font=("Arial", 24, "bold"))  # standard turtle style also works

# Fill — use begin_fill / end_fill to fill any closed shape
t.fillcolor("yellow")
t.begin_fill()
t.circle(100)       # draw the shape
t.end_fill()        # fills the enclosed area with fillcolor

# State
t.position()              # returns (x, y)  — alias: t.pos()
t.heading()               # returns current angle in degrees
t.xcor(); t.ycor()        # current x / y
t.distance(x, y)          # distance to a point (or another turtle)
t.towards(x, y)           # heading that points at (x, y) — use with t.setheading()
t.clear()                 # erase everything this turtle drew
t.done()                  # sends the drawing to the Output Panel (always call it at the end;
                          # if forgotten, the drawing is still shown when the program ends)

# Several turtles (e.g. a race) all draw on ONE shared canvas.
# Also accepted from standard turtle tutorials: up()/down(), isdown(), setposition(x, y),
# t.mainloop() and t.exitonclick() (both the same as t.done()).
# speed(), hideturtle()/ht(), showturtle()/st() and shape() are accepted but do nothing —
# the drawing appears all at once when done() is called (no animation).
# Very large drawings are capped at about 20,000 points.
\`\`\`

IMPORTANT — only use the methods listed above. Do NOT use: stamp(), undo(), tracer(), onclick(), onkey(), listen(), screen(), Screen(), turtlesize(), shapesize(), \`import turtle\`, or any other standard Python turtle module feature not listed here. Do not rely on speed() for animation — it has no effect.

---

## Adventure Scenes

NOTE: Adventure Scenes and Turtle cannot be used in the same program — they use separate renderers.

\`\`\`python
from pylearn import scene, say, ask, show_sprite, move_sprite, hide_sprite, show_text, clear_text

scene("forest")            # set background — built-in names: forest, cave, village, dungeon
                           # custom: upload an image file (without extension) in the Images panel

# Sprites — coordinates are in virtual 0–500 space (top-left origin), scaled to panel size
show_sprite("hero", x=50, y=80)            # place a sprite
show_sprite("hero", x=50, y=80, size=120)  # override sprite width (aspect ratio preserved)
move_sprite("hero", x=200, y=80)           # instant move
move_sprite("hero", x=200, y=80, duration=0.5)  # animated move over 0.5 seconds
hide_sprite("hero")                        # remove a sprite from the scene

# NOTE: scene() automatically clears all sprites AND the say() messages — each scene starts fresh.
#       Call say() AFTER scene().
# Text labels (show_text) are NOT cleared by scene() — they act as persistent HUD overlays.

# Text labels (HUD / score / overlay) — same 0–500 coordinate space
show_text("score", "Score: 10", x=10, y=10)             # place or update a label (x,y optional: kept from prev call)
show_text("score", "Score: 99")                          # update text only — x/y/size/color preserved
show_text("score", "Score: 10", x=10, y=10, size=28, color="yellow")  # with style
show_text("score", "Score: 10", x=10, y=10, background="#000000")     # opaque background
clear_text("score")        # remove one label by name
clear_text()               # remove all labels

say("Story text shown in the scene overlay.")
say("Bold warning!", color="yellow", size=22)
say("Highlighted message", color="white", size=18, background="#cc0000")

answer = ask("A question the player types an answer to?")
answer = ask("Your name?", color="cyan", size=20)
\`\`\`

Sprites: upload a picture (JPG, PNG, WebP or animated GIF) named e.g. \`hero.png\` via the Images panel, then
reference it by the name shown there (without extension): \`show_sprite("hero", 50, 80)\`.
Pictures the teacher shares are listed under "Bilder für alle" and work the same way, by their name, without uploading
anything. The student's own picture wins when both have the same name. Other students' pictures cannot be used.
Without an uploaded image, the sprite is shown as a small box with its name, so an emoji as the name
(\`show_sprite("🐉", x=200, y=200)\`) is a quick figure without uploading anything
(the box ignores \`size\`, so the emoji stays small).

---

## HTML Output

\`\`\`python
pylearn.display("<h1>Hello</h1><p>Any HTML works here.</p>", mime="text/html")
pylearn.show("<b>Shortcut</b>: show() on a string renders it as HTML too")
\`\`\`

HTML output is shown in a sandboxed box about 300 px high: HTML and CSS work, JavaScript does not run
(no \`<script>\`, no \`onclick\`). Keep the content small.

---

## Images

\`\`\`python
pylearn.display_image("photo.png")   # reads the file, sends it as base64 to Output Panel
                                     # file must be in the same folder as the script
\`\`\`

Workspace files are text files, so a student cannot put a photo next to the program: display_image only
works for image files the program creates itself. Pictures uploaded in the Images panel are for adventure
scenes: \`scene("name")\` as background or \`show_sprite("name", x, y)\` as a figure.

---

## Raw Protocol (advanced)

Any Python code can emit rich output without importing pylearn:

\`\`\`python
import json, sys
msg = {"mime": "text/html", "data": "<h1>Hi</h1>"}
sys.stdout.write("\\x00PYLEARN_DISPLAY\\x00" + json.dumps(msg) + "\\x00")
sys.stdout.flush()
\`\`\`

---

## Multi-file Programs

A workspace can contain several \`.py\` files. When you press **Run**, all files are written to the same temp directory, so you can split code into modules and import normally.

**Rule:** the file **active in the editor** when Run is pressed is the entry point.

### Example — two-file adventure

\`\`\`python
# forest.py  — helper module
def enter(name: str, score: int = 0):
    """Return (story_text: str, new_score: int)."""
    return f"{name} steps into the forest.", score + 10

def fight(health: int, damage: int = 5) -> int:
    """Reduce health by damage, minimum 0."""
    return max(0, health - damage)

def is_alive(health: int) -> bool:
    return health > 0
\`\`\`

\`\`\`python
# main.py  — entry point (active when Run is pressed)
import forest                               # works because forest.py is in the same workspace

name = input("Your name? ")                 # str
text, score = forest.enter(name, score=0)   # returns (str, int)
print(text)

health: int = 30
health = forest.fight(health, damage=12)    # int, int  → int
alive: bool = forest.is_alive(health)       # int       → bool

print(f"Score: {score}   Health: {health}   Alive: {alive}")
\`\`\`

### Parameter types

| Type | Example value | Parameter syntax |
|------|--------------|-----------------|
| \`str\`   | \`"Alice"\`       | \`name: str\` |
| \`int\`   | \`42\`            | \`score: int = 0\` |
| \`float\` | \`3.14\`          | \`speed: float = 1.0\` |
| \`bool\`  | \`True\` / \`False\` | \`alive: bool = True\` |
| \`list\`  | \`[1, 2, 3]\`     | \`items: list = []\` |

### Tips

- Import by filename without \`.py\`: file \`forest.py\` → \`import forest\`
- Guard entry-point code so it doesn't run on import:
  \`\`\`python
  if __name__ == "__main__":
      main()
  \`\`\`
- Return multiple values with a tuple: \`return score, health\` → unpack as \`score, health = func()\`
- \`.prompt\` files are ignored — they are AI prompt templates, never executed
`.trim();
