"""
PyLearn universal output library.

Provides a single `show()` function that renders rich output (Plotly charts,
Pandas DataFrames, HTML, images) in the PyLearn Output Panel via duck-typing.

Also provides a Turtle class for simple drawing and adventure helpers
(scene, say, ask, show_sprite, move_sprite, show_text, clear_text) for the visual-novel system.

Protocol: writes \x00PYLEARN_DISPLAY\x00{json}\x00 to stdout.
The PyLearn server intercepts these markers and routes them to the browser.
"""

import sys
import json
import math

# ---------------------------------------------------------------------------
# Core display protocol
# ---------------------------------------------------------------------------

_START = "\x00PYLEARN_DISPLAY\x00"
_END = "\x00"


def _emit(mime, data, display_id=None, append=False):
    """Send a display message through the PyLearn protocol."""
    msg = {"mime": mime, "data": data}
    if display_id is not None:
        msg["id"] = str(display_id)
    if append:
        msg["append"] = True
    try:
        payload = json.dumps(msg, default=str, allow_nan=False)
    except ValueError:
        # NaN / Infinity (e.g. math.tan near 90°) is not valid JSON — the
        # browser would drop the whole chart. Send those values as gaps instead.
        payload = json.dumps(_clean_floats(msg), default=str)
    sys.stdout.write(_START + payload + _END)
    sys.stdout.flush()


def _clean_floats(obj):
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, dict):
        return {k: _clean_floats(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_clean_floats(v) for v in obj]
    return obj


# ---------------------------------------------------------------------------
# Universal show() — duck-typing detection
# ---------------------------------------------------------------------------

def show(obj):
    """Display any supported object in the Output Panel.

    Supported types (detected by duck-typing):
    - Plotly figures (has .to_plotly_json)
    - Pandas DataFrames/Series (has ._repr_html_)
    - Strings → rendered as HTML
    - Everything else → text/plain
    """
    if hasattr(obj, "to_plotly_json"):
        # Plotly figure
        _emit("application/vnd.plotly+json", obj.to_plotly_json())
    elif hasattr(obj, "_repr_html_"):
        # Pandas DataFrame, Styler, etc.
        _emit("text/html", obj._repr_html_())
    elif isinstance(obj, str):
        _emit("text/html", obj)
    else:
        _emit("text/plain", str(obj))


def display(data, mime="text/html"):
    """Send raw data with an explicit MIME type."""
    _emit(mime, data)


def display_image(filepath):
    """Read an image file and display it as base64 PNG."""
    import base64
    import os
    if not os.path.exists(filepath):
        # Uploaded pictures are stored as .webp, whatever the original was called.
        uploaded = os.path.splitext(filepath)[0] + ".webp"
        if os.path.exists(uploaded):
            filepath = uploaded
    with open(filepath, "rb") as f:
        encoded = base64.b64encode(f.read()).decode("ascii")
    # Detect mime from extension
    ext = filepath.rsplit(".", 1)[-1].lower() if "." in filepath else "png"
    mime_map = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg",
                "gif": "image/gif", "svg": "image/svg+xml", "webp": "image/webp"}
    mime = mime_map.get(ext, "image/png")
    _emit(mime, encoded)


# ---------------------------------------------------------------------------
# Figure — simple chart builder (rendered via Plotly, no third-party packages)
# ---------------------------------------------------------------------------

class Figure:
    """Build a chart with simple methods, then display it with pylearn.show(fig).

    Compute the x/y values with plain Python (and the `math` module) — no numpy,
    pandas, matplotlib or plotly needed. show() detects the .to_plotly_json()
    method on this object and renders it as an interactive chart.

    Usage:
        import pylearn, math
        xs = [i / 10 for i in range(0, 63)]
        fig = pylearn.Figure(title="Sine and Cosine")
        fig.line(xs, [math.sin(x) for x in xs], name="sin(x)")
        fig.line(xs, [math.cos(x) for x in xs], name="cos(x)")
        pylearn.show(fig)
    """

    def __init__(self, title="", height=300):
        self._title = title
        self._height = height
        self._traces = []

    def _add(self, trace_type, x, y, name, mode=None):
        try:
            x, y = list(x), list(y)
        except TypeError:
            raise TypeError("x and y must be lists of values, e.g. fig.line([1, 2, 3], [4, 5, 6])") from None
        if len(x) != len(y):
            raise ValueError("x has %d values but y has %d — they must be the same length." % (len(x), len(y)))
        trace = {"type": trace_type, "x": x, "y": y}
        if mode is not None:
            trace["mode"] = mode
        if name is not None:
            trace["name"] = name
        self._traces.append(trace)
        return self  # allow chaining: fig.line(...).line(...)

    def line(self, x, y, name=None):
        """Add a connected-line series (a curve)."""
        return self._add("scatter", x, y, name, mode="lines")

    def points(self, x, y, name=None):
        """Add a series of separate dots (scatter)."""
        return self._add("scatter", x, y, name, mode="markers")

    def bar(self, x, y, name=None):
        """Add a bar series."""
        return self._add("bar", x, y, name)

    def to_plotly_json(self):
        """Duck-typing hook used by pylearn.show() — returns a Plotly figure dict."""
        return {
            "data": self._traces,
            # Plotly 3 only accepts the object form of title.
            "layout": {"title": {"text": str(self._title)}, "height": self._height},
        }


# ---------------------------------------------------------------------------
# Turtle graphics
# ---------------------------------------------------------------------------

class _Screen:
    """The one drawing canvas shared by every Turtle in a program.

    Like standard Python turtle, all turtles draw on the same screen, so a
    "turtle race" with two turtles shows up as one picture, not two.
    """

    # Upper bound on recorded points so a huge loop can't send megabytes to
    # the browser (slow classroom WiFi, older laptops).
    MAX_POINTS = 20000

    def __init__(self, width, height):
        self.width = width
        self.height = height
        self.bg = None
        self.grid = False
        self.commands = []   # list of [owner_id, cmd_dict]
        self.points = 0
        self.dirty = False
        self.warned = False

    def add(self, owner, cmd, points=1):
        if self.points + points > self.MAX_POINTS:
            self._warn()
            return False
        self.points += points
        self.commands.append([owner, cmd])
        self.dirty = True
        return True

    def _warn(self):
        if not self.warned:
            self.warned = True
            print("[pylearn] Your drawing is very big — only the first part is shown. "
                  "Try fewer steps in your loop.")

    def _grid_commands(self):
        """Grid lines every 50 pixels and numbers every 100, drawn under the picture."""
        w, h = self.width, self.height
        step = 50 * max(1, math.ceil(max(w, h) / 2000))  # huge canvas: fewer lines
        cmds = []

        def line(x1, y1, x2, y2, strong):
            cmds.append({"cmd": "path", "points": [[x1, y1], [x2, y2]],
                         "color": "#94a3b8" if strong else "#dbe3ec", "width": 1})

        def label(x, y, text, align="left", weight=""):
            cmds.append({"cmd": "text", "x": x, "y": y, "text": text, "color": "#475569",
                         "size": 16, "align": align, "weight": weight, "family": "sans-serif"})

        for x in range(step, math.ceil(w), step):
            line(x, 0, x, h, x % (2 * step) == 0)
        for y in range(step, math.ceil(h), step):
            line(0, y, w, y, y % (2 * step) == 0)
        label(4, 17, "0")
        for x in range(2 * step, math.ceil(w), 2 * step):
            label(x + 4, 17, str(x))
        for y in range(2 * step, math.ceil(h), 2 * step):
            label(4, y - 4, str(y))
        label(w - 6, 17, "x", "right", "bold")
        label(4, h - 6, "y", "left", "bold")
        return cmds

    def emit(self):
        commands = []
        if self.bg is not None:
            commands.append({"cmd": "bgcolor", "color": self.bg})
        if self.grid:
            commands.extend(self._grid_commands())
        commands.extend(cmd for _, cmd in self.commands)
        _emit("application/vnd.pylearn.canvas+json", {
            "commands": commands,
            "width": self.width,
            "height": self.height,
        }, display_id="pylearn-turtle")
        self.dirty = False


_screen = None


def _get_screen(width, height):
    global _screen
    if _screen is None:
        _screen = _Screen(width, height)
        import atexit
        atexit.register(_flush_screen)
    else:
        # A later Turtle asking for a bigger canvas grows the shared screen.
        _screen.width = max(_screen.width, width)
        _screen.height = max(_screen.height, height)
    return _screen


def _flush_screen():
    """At program exit, show the drawing even if the student forgot t.done()."""
    if _screen is not None and _screen.dirty:
        try:
            _screen.emit()
        except Exception:
            pass


def _color(*args):
    """Normalise a colour the way kids write it in turtle tutorials.

    "red", "#ff0000", "light blue" (→ "lightblue"), (255, 0, 0), (1.0, 0, 0)
    and pencolor(255, 0, 0) all work.
    """
    if len(args) == 1:
        c = args[0]
    elif len(args) == 3:
        c = args
    else:
        raise TypeError("A colour is a name like \"red\", a code like \"#ff0000\", "
                        "or three numbers like (255, 0, 0).")
    if isinstance(c, (tuple, list)):
        if len(c) != 3:
            raise TypeError("An RGB colour needs exactly three numbers, like (255, 0, 0).")
        r, g, b = c
        if all(0 <= v <= 1 for v in (r, g, b)):  # turtle's default 0.0–1.0 mode
            r, g, b = (round(v * 255) for v in (r, g, b))
        r, g, b = (max(0, min(255, int(v))) for v in (r, g, b))
        return "rgb(%d, %d, %d)" % (r, g, b)
    c = str(c).strip()
    if not c.startswith("#") and "(" not in c:
        c = c.replace(" ", "").lower()
    return c


class Turtle:
    """Simple turtle graphics — collects draw commands, renders on done().

    Coordinates: origin (0, 0) is the TOP-LEFT corner, y grows downward.
    The turtle starts in the middle of the canvas.

    Usage:
        t = Turtle()
        t.forward(100)
        t.right(90)
        t.forward(50)
        t.done()
    """

    _next_id = 0

    def __init__(self, width=600, height=400):
        Turtle._next_id += 1
        self._id = Turtle._next_id
        self._screen = _get_screen(width, height)
        self._width = width
        self._height = height
        self._x = width / 2
        self._y = height / 2
        self._heading = 0  # degrees, 0 = right (east), 90 = down
        self._pen = True
        self._color = "#000000"
        self._fill_color = None
        self._line_width = 2
        self._fill_mode = False
        self._fill_path = []
        self._fill_anchor = None  # last command before begin_fill (polygon goes after it)
        self._last_path = None    # path dict we can keep extending with new points

    # -- internal drawing helpers --

    def _line_to(self, new_x, new_y):
        if not self._pen:
            # A pen-up move ends the current stroke: the next pen-down line starts a new path.
            self._last_path = None
        if self._pen:
            p = [round(new_x, 1), round(new_y, 1)]
            last = self._last_path
            cmds = self._screen.commands
            if (last is not None and cmds and cmds[-1][1] is last
                    and last["color"] == self._color and last["width"] == self._line_width):
                if self._screen.points + 1 <= self._screen.MAX_POINTS:
                    last["points"].append(p)
                    self._screen.points += 1
                    self._screen.dirty = True
                else:
                    self._screen._warn()
            else:
                cmd = {
                    "cmd": "path",
                    "points": [[round(self._x, 1), round(self._y, 1)], p],
                    "color": self._color, "width": self._line_width,
                }
                self._last_path = cmd if self._screen.add(self._id, cmd, points=2) else None
        self._x, self._y = new_x, new_y
        if self._fill_mode:
            self._fill_path.append((self._x, self._y))

    def _add(self, cmd):
        self._last_path = None
        self._screen.add(self._id, cmd)

    # -- Movement --

    def forward(self, distance):
        """Move forward by distance pixels."""
        rad = math.radians(self._heading)
        self._line_to(self._x + distance * math.cos(rad),
                      self._y + distance * math.sin(rad))

    def backward(self, distance):
        """Move backward by distance pixels."""
        self.forward(-distance)

    def right(self, angle):
        """Turn right (clockwise) by angle degrees."""
        self._heading = (self._heading + angle) % 360

    def left(self, angle):
        """Turn left (counter-clockwise) by angle degrees."""
        self._heading = (self._heading - angle) % 360

    def setheading(self, angle):
        """Set the turtle's heading to an absolute angle (0=right/east, 90=down, 180=left, 270=up)."""
        self._heading = angle % 360

    def goto(self, x, y=None):
        """Move to absolute position (x, y). Draws if pen is down."""
        if y is None:
            x, y = x  # goto((x, y)) like standard turtle
        self._line_to(x, y)

    def setx(self, x):
        self.goto(x, self._y)

    def sety(self, y):
        self.goto(self._x, y)

    def home(self):
        """Go back to the middle of the canvas, facing right."""
        self.goto(self._width / 2, self._height / 2)
        self._heading = 0

    # -- Fill --

    def begin_fill(self):
        """Start recording a fill region. Call end_fill() to close and fill it."""
        self._fill_mode = True
        # The polygon goes right before the first command drawn after begin_fill (so it
        # renders under the outline). Remember that command's neighbour, not an index:
        # another turtle's clear() can remove earlier commands in the meantime.
        cmds = self._screen.commands
        self._fill_anchor = cmds[-1] if cmds else None
        self._fill_path = [(self._x, self._y)]
        self._last_path = None

    def end_fill(self):
        """Fill the region drawn since begin_fill() using the current fill color."""
        if self._fill_mode and len(self._fill_path) > 2:
            n = len(self._fill_path)
            if self._screen.points + n <= self._screen.MAX_POINTS:
                self._screen.points += n
                cmds = self._screen.commands
                idx = 0
                if self._fill_anchor is not None:
                    for i in range(len(cmds) - 1, -1, -1):
                        if cmds[i] is self._fill_anchor:
                            idx = i + 1
                            break
                self._screen.commands.insert(idx, [self._id, {
                    "cmd": "polygon",
                    "points": [{"x": round(x, 2), "y": round(y, 2)} for x, y in self._fill_path],
                    "color": self._fill_color or self._color,
                }])
                self._screen.dirty = True
            else:
                self._screen._warn()
        self._fill_mode = False
        self._fill_path = []
        self._last_path = None

    # -- Pen control --

    def penup(self):
        self._pen = False

    def pendown(self):
        self._pen = True

    def isdown(self):
        return self._pen

    def pensize(self, width=None):
        if width is None:
            return self._line_width
        self._line_width = width

    def pencolor(self, *args):
        self._color = _color(*args)

    def fillcolor(self, *args):
        self._fill_color = _color(*args)

    def color(self, *args):
        """color("red") sets pen; color("red", "yellow") sets pen and fill;
        color(255, 0, 0) sets both to an RGB colour."""
        if len(args) == 2:
            self._color = _color(args[0])
            self._fill_color = _color(args[1])
        else:
            self._color = _color(*args)
            self._fill_color = self._color

    # -- Drawing shapes --

    def dot(self, size=5, color=None):
        """Draw a filled dot (size = diameter) at current position."""
        self._add({
            "cmd": "circle",
            "cx": round(self._x, 2), "cy": round(self._y, 2),
            "r": size / 2,
            "color": _color(color) if color is not None else self._color, "fill": True
        })

    def circle(self, radius, extent=360, steps=None):
        """Draw a circle or arc, like standard Python turtle.

        The centre is `radius` pixels to the turtle's LEFT, so facing right,
        circle(50) draws a circle above the turtle. Negative radius = the
        centre is on the right (circle goes the other way).
        extent: arc angle in degrees (default 360 = full circle, 180 = half).
        """
        if steps is None:
            steps = max(int(abs(extent) / 5), 4)
        w = extent / steps
        w2 = w / 2
        step = 2 * radius * math.sin(math.radians(w2))
        if radius < 0:
            step, w, w2 = -step, -w, -w2
        self.left(w2)
        for _ in range(steps):
            self.forward(step)
            self.left(w)
        self.left(-w2)

    def write(self, text, move=False, align="left", font=None, font_size=16):
        """Write text at current position.

        Also accepts standard turtle style: write("Hi", font=("Arial", 24, "bold")).
        """
        if isinstance(move, (int, float)) and not isinstance(move, bool) and font is None:
            # Older PyLearn lessons call write("Score", 32): the second argument is the size.
            font_size, move = move, False
        size = font_size
        weight = ""
        family = "sans-serif"
        if isinstance(font, (tuple, list)):
            if len(font) > 0 and font[0]:
                family = str(font[0])
            if len(font) > 1:
                size = font[1]
            if len(font) > 2 and "bold" in str(font[2]):
                weight = "bold"
        elif isinstance(font, (int, float)):
            size = font
        if align not in ("left", "center", "right"):
            align = "left"
        self._add({
            "cmd": "text",
            "x": round(self._x, 2), "y": round(self._y, 2),
            "text": str(text), "color": self._color, "size": size,
            "align": align, "weight": weight, "family": family,
        })

    # -- State queries --

    def position(self):
        return (self._x, self._y)

    def xcor(self):
        return self._x

    def ycor(self):
        return self._y

    def heading(self):
        return self._heading

    def distance(self, x, y=None):
        """Distance from the turtle to (x, y) or to another turtle."""
        if isinstance(x, Turtle):
            x, y = x.position()
        elif y is None:
            x, y = x
        return math.hypot(x - self._x, y - self._y)

    def towards(self, x, y=None):
        """Heading that points from the turtle to (x, y) — use with setheading()."""
        if isinstance(x, Turtle):
            x, y = x.position()
        elif y is None:
            x, y = x
        return math.degrees(math.atan2(y - self._y, x - self._x)) % 360

    # -- Accepted so tutorial code doesn't crash (the drawing appears all at once) --

    def speed(self, speed=None):
        return 0

    def hideturtle(self):
        pass

    def showturtle(self):
        pass

    def shape(self, name=None):
        return "classic"

    # -- Standard turtle aliases --
    fd = forward
    bk = backward
    back = backward
    rt = right
    lt = left
    seth = setheading
    setpos = goto
    setposition = goto
    pu = penup
    up = penup
    pd = pendown
    down = pendown
    width = pensize
    pos = position
    ht = hideturtle
    st = showturtle

    # -- Canvas control --

    def clear(self):
        """Erase everything this turtle has drawn (keeps position/heading)."""
        kept = [c for c in self._screen.commands if c[0] != self._id]
        self._screen.commands = kept
        # Erased drawing no longer counts towards the size cap.
        self._screen.points = sum(len(c[1].get("points", ())) or 1 for c in kept)
        self._screen.dirty = True
        self._last_path = None

    def bgcolor(self, *args):
        """Set the canvas background colour."""
        self._screen.bg = _color(*args)
        self._screen.dirty = True

    def grid(self):
        """Show a grid with x and y numbers under the drawing, to read coordinates."""
        self._screen.grid = True
        self._screen.dirty = True

    def done(self):
        """Send the drawing to the Output Panel.

        Calling done() again later updates the same picture instead of adding
        a second one.
        """
        self._screen.emit()

    mainloop = done
    exitonclick = done



# ---------------------------------------------------------------------------
# Adventure helpers (visual-novel system)
# ---------------------------------------------------------------------------
# These emit scene events via the display protocol.
# They are compatible with the old `from adventure import scene, say, ask`
# API but route through the unified display system.

def scene(name):
    """Set the adventure background scene.
    Clears all sprites and story messages so each scene starts fresh.
    Text labels (show_text) are preserved — they act as persistent HUD overlays.
    """
    _emit("application/vnd.pylearn.scene+json", {"type": "scene", "name": str(name)})
    print("--- Scene:", str(name), "---")


def show_sprite(sprite, x=0, y=0, size=None):
    """Show a sprite on the adventure scene.
    x, y: position in virtual coordinates (0–500, top-left origin).
    size: sprite width in virtual units (default ~80). Aspect ratio is preserved.
    """
    payload = {"type": "show", "sprite": str(sprite), "x": int(x), "y": int(y)}
    if size is not None:
        payload["size"] = int(size)
    _emit("application/vnd.pylearn.scene+json", payload)


def hide_sprite(sprite):
    """Remove a sprite from the scene."""
    _emit("application/vnd.pylearn.scene+json", {"type": "hide", "sprite": str(sprite)})


def move_sprite(sprite, x=0, y=0, duration=0):
    """Move a sprite to a new position.
    duration: how long the move takes in seconds (e.g. 0.5 for half a second).
    """
    _emit("application/vnd.pylearn.scene+json", {
        "type": "move", "sprite": str(sprite), "x": int(x), "y": int(y),
        "duration": float(duration),
    })


_SENTINEL = object()

def show_text(name, text, x=_SENTINEL, y=_SENTINEL, *, size=_SENTINEL, color=_SENTINEL, background=_SENTINEL):
    """Place or update a text label on the adventure scene.
    name: unique label id — re-calling with the same name updates it.
    text: the string to display.
    x, y: position in virtual 0–500 space. Kept from previous call if not passed.
    size: font size in px (default 20). Kept from previous call if not passed.
    color: text color — name ('white', 'red') or hex ('#ff0000'). Default 'white'.
    background: background color, or None for transparent. Default None.
    """
    payload = {"type": "show_text", "name": str(name), "text": str(text)}
    if x is not _SENTINEL:
        payload["x"] = int(x)
    if y is not _SENTINEL:
        payload["y"] = int(y)
    if size is not _SENTINEL:
        payload["size"] = int(size)
    if color is not _SENTINEL:
        payload["color"] = str(color)
    if background is not _SENTINEL:
        payload["background"] = str(background) if background is not None else None
    _emit("application/vnd.pylearn.scene+json", payload)


def clear_text(name=None):
    """Remove a text label from the scene.
    clear_text('score') — removes that label.
    clear_text()        — removes all labels.
    """
    payload = {"type": "clear_text"}
    if name is not None:
        payload["name"] = str(name)
    _emit("application/vnd.pylearn.scene+json", payload)


def say(text, *, color=None, size=None, background=None):
    """Display story text in the adventure panel.
    color: text color — name ('white', 'yellow') or hex ('#ff0000'). Default white.
    size: font size in px (e.g. 20). Default 16.
    background: background color string, or None for transparent.
    """
    payload = {"type": "say", "text": str(text)}
    if color is not None:
        payload["color"] = str(color)
    if size is not None:
        payload["size"] = int(size)
    if background is not None:
        payload["background"] = str(background)
    _emit("application/vnd.pylearn.scene+json", payload)
    print(str(text))


def ask(prompt, *, color=None, size=None, background=None):
    """Ask the player a question (waits for input).
    color: question text color. Default light blue.
    size: font size in px. Default 16.
    background: background color for the question box, or None for default.
    """
    payload = {"type": "ask", "prompt": str(prompt)}
    if color is not None:
        payload["color"] = str(color)
    if size is not None:
        payload["size"] = int(size)
    if background is not None:
        payload["background"] = str(background)
    _emit("application/vnd.pylearn.scene+json", payload)
    try:
        return input(prompt)
    finally:
        # Hide the question box once answered, so it doesn't linger under the
        # next say() and invite typing while the program isn't waiting.
        _emit("application/vnd.pylearn.scene+json", {"type": "ask_done"})
