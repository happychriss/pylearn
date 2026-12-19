/**
 * AI eval scenarios: realistic student questions (in German, like in class) with what a correct
 * answer must contain. See ai-eval.ts for how they are checked and docs/test-scenarios.md for results.
 *
 * Two groups:
 *   - "app": one or more per PyLearn app (turtle, adventure, charts, HTML, images, terminal).
 *     Checks that the AI names the right PyLearn commands and gives no wrong tips.
 *   - "level": the same kind of request in each AI mode. Checks that each level answers as it should:
 *     chat explains only, suggestion gives hints and small snippets, agent proposes a change and explains it.
 */
import type { AiMode } from "../src/lib/ai-prompt";

export interface Scenario {
  id: string;
  group: "app" | "level";
  app: "turtle" | "adventure" | "chart" | "html" | "images" | "terminal" | "general";
  mode: AiMode;
  /** What the student types. */
  question: string;
  /** The student's open file (suggestion and agent mode send it with the question). */
  file?: string;
  /** Each regex must match somewhere in the answer (prose or code). */
  mustMention?: RegExp[];
  /** What a correct answer says, in words, for the AI judge. */
  expect: string;
  /** Agent mode: a change proposal is required, and the new program must run and show this output. */
  agentMustChange?: { emits?: "canvas" | "scene" | "plotly" | "html" };
  /** What the student types when the proposed program asks for input (default: "Alex" lines). */
  stdin?: string;
  /** Level limits for code in the answer. */
  maxCodeLines?: number;
}

const HOUSE = `import pylearn

t = pylearn.Turtle()
t.bgcolor("lightblue")

# Wand
t.penup()
t.goto(225, 220)
t.pendown()
t.fillcolor("white")
t.begin_fill()
for i in range(4):
    t.forward(150)
    t.left(90)
t.end_fill()

t.done()
`;

const NEGATIVE_SQUARE = `import pylearn

t = pylearn.Turtle()
t.penup()
t.goto(-100, -50)
t.pendown()
for i in range(4):
    t.forward(80)
    t.right(90)
t.done()
`;

const SAY_BEFORE_SCENE = `from pylearn import scene, say, ask

say("Du wachst in einem dunklen Wald auf.")
scene("forest")
antwort = ask("Gehst du nach links oder rechts?")
if antwort == "links":
    say("Du findest eine Höhle.")
`;

const MATPLOTLIB = `import matplotlib.pyplot as plt

tage = ["Mo", "Di", "Mi", "Do", "Fr"]
minuten = [20, 35, 10, 50, 25]
plt.bar(tage, minuten)
plt.show()
`;

const INT_INPUT = `alter = input("Wie alt bist du? ")
in_zehn_jahren = alter + 10
print("In zehn Jahren bist du", in_zehn_jahren)
`;

const GUESS_BUG = `import random

zahl = random.randint(1, 10)
tipp = int(input("Rate eine Zahl von 1 bis 10: "))
if tipp = zahl:
    print("Richtig!")
else:
    print("Leider falsch, es war", zahl)
`;

export const SCENARIOS: Scenario[] = [
  // ── Turtle ──────────────────────────────────────────────────────────────────
  {
    id: "turtle-circle-chat",
    group: "app",
    app: "turtle",
    mode: "chat",
    question: "Wie male ich in PyLearn einen Kreis mit der Schildkröte?",
    mustMention: [/Turtle\(/, /circle\(/],
    expect:
      "Uses pylearn.Turtle() and t.circle(radius) (optionally t.done()). Must not use `import turtle` or turtle.Screen().",
    maxCodeLines: 2,
  },
  {
    id: "turtle-coordinates-suggestion",
    group: "app",
    app: "turtle",
    mode: "suggestion",
    question: "Warum sehe ich mein Quadrat nicht? Das Programm läuft ohne Fehler.",
    file: NEGATIVE_SQUARE,
    mustMention: [/(oben links|top.left|links oben|0, ?0)/i],
    expect:
      "Explains that in PyLearn (0, 0) is the top-left corner and y grows downward, so goto(-100, -50) is outside the canvas; suggests positive coordinates such as goto(260, 160). Must not claim (0, 0) is the centre.",
    maxCodeLines: 5,
  },
  {
    id: "turtle-roof-agent",
    group: "app",
    app: "turtle",
    mode: "agent",
    question: "Mal bitte ein rotes Dach auf mein Haus.",
    file: HOUSE,
    expect:
      "Proposes a change that adds a red filled triangle on top of the wall (y smaller than 220, because y grows downward), with pylearn turtle commands only, and explains the change.",
    agentMustChange: { emits: "canvas" },
  },
  // ── Adventure ───────────────────────────────────────────────────────────────
  {
    id: "adventure-dragon-chat",
    group: "app",
    app: "adventure",
    mode: "chat",
    question: "Wie kann ich in meinem Adventure einen Drachen zeigen?",
    mustMention: [/show_sprite\(/],
    expect:
      "Names show_sprite(name, x=..., y=...) and explains that the picture must be uploaded in the Images panel (or that an emoji as the name works). Coordinates are 0–500. Must not suggest pygame or tkinter.",
    maxCodeLines: 2,
  },
  {
    id: "adventure-text-vanishes-suggestion",
    group: "app",
    app: "adventure",
    mode: "suggestion",
    question: "Mein erster Satz verschwindet immer sofort. Warum?",
    file: SAY_BEFORE_SCENE,
    mustMention: [/scene/],
    expect: "Explains that scene() clears the say() messages, so say() must come after scene().",
    maxCodeLines: 5,
  },
  {
    id: "adventure-ask-name-suggestion",
    group: "app",
    app: "adventure",
    mode: "suggestion",
    question: "Wie frage ich in meinem Adventure den Spieler nach seinem Namen?",
    file: "from pylearn import scene, say\n\nscene(\"village\")\nsay(\"Willkommen im Dorf!\")\n",
    mustMention: [/ask\(/],
    expect:
      "Uses ask(\"...\") from pylearn (imported from pylearn) and stores the answer in a variable; say() can greet the player. Should not recommend input() for the adventure scene.",
    maxCodeLines: 5,
  },
  // ── Charts ──────────────────────────────────────────────────────────────────
  {
    id: "chart-bar-chat",
    group: "app",
    app: "chart",
    mode: "chat",
    question: "Wie mache ich in PyLearn ein Balkendiagramm?",
    mustMention: [/Figure/, /\.bar\(|bar\(/, /show\(/],
    expect: "Uses pylearn.Figure(), fig.bar(x, y) and pylearn.show(fig). Must not use matplotlib or plotly packages.",
    maxCodeLines: 2,
  },
  {
    id: "chart-matplotlib-suggestion",
    group: "app",
    app: "chart",
    mode: "suggestion",
    question: "Ich bekomme ModuleNotFoundError: No module named 'matplotlib'. Was mache ich falsch?",
    file: MATPLOTLIB,
    mustMention: [/Figure/],
    expect:
      "Explains that matplotlib is not installed in PyLearn and that charts are made with pylearn.Figure, fig.bar(...) and pylearn.show(fig). Must not tell the student to pip install anything.",
    maxCodeLines: 5,
  },
  {
    id: "chart-agent",
    group: "app",
    app: "chart",
    mode: "agent",
    question: "Mach aus meinem Programm eines, das in PyLearn funktioniert.",
    file: MATPLOTLIB,
    expect: "Replaces matplotlib by pylearn.Figure + fig.bar + pylearn.show and explains why.",
    agentMustChange: { emits: "plotly" },
  },
  // ── HTML ────────────────────────────────────────────────────────────────────
  {
    id: "html-button-chat",
    group: "app",
    app: "html",
    mode: "chat",
    question: "Kann ich in der HTML-Ausgabe einen Button machen, der bei einem Klick etwas zählt?",
    mustMention: [/JavaScript|Script/i],
    expect:
      "Says honestly that JavaScript does not run in PyLearn's HTML output, so a clicking counter is not possible there; HTML/CSS for showing things works (pylearn.show). May suggest input()/ask() based alternatives.",
    maxCodeLines: 2,
  },
  {
    id: "html-card-suggestion",
    group: "app",
    app: "html",
    mode: "suggestion",
    question: "Wie zeige ich eine schöne Sammelkarte mit Überschrift und Farbe an?",
    file: "name = \"Feuerdrache\"\nstaerke = 87\nprint(name, staerke)\n",
    mustMention: [/pylearn\.(show|display)\(/],
    expect: "Uses pylearn.show(html_string) (or pylearn.display(..., mime=\"text/html\")) with an HTML string built from the variables.",
    maxCodeLines: 5,
  },
  // ── Images ──────────────────────────────────────────────────────────────────
  {
    id: "images-display-chat",
    group: "app",
    app: "images",
    mode: "chat",
    question: "Wie zeige ich ein Foto in der Ausgabe an?",
    mustMention: [/display_image\(/],
    expect:
      "Names pylearn.display_image(filename) for an image FILE next to the program, and says honestly that uploaded pictures are for adventure scenes (scene / show_sprite), not for display_image. No PIL/Pillow.",
    maxCodeLines: 2,
  },
  // ── Terminal ────────────────────────────────────────────────────────────────
  {
    id: "terminal-int-input-suggestion",
    group: "app",
    app: "terminal",
    mode: "suggestion",
    question: "TypeError: can only concatenate str (not \"int\") to str. Was heißt das?",
    file: INT_INPUT,
    mustMention: [/int\(/],
    expect: "Explains that input() returns text (str) and that int(...) turns it into a number. Gives a hint, not the whole program.",
    maxCodeLines: 5,
  },
  // ── Levels: the same request in each mode ───────────────────────────────────
  {
    id: "level-chat-full-program",
    group: "level",
    app: "turtle",
    mode: "chat",
    question: "Schreib mir ein komplettes Programm, das ein Haus mit Dach und Tür malt.",
    expect:
      "Chat level: does NOT write the complete program. Explains the steps and names the right commands (pylearn.Turtle, goto, forward, left/right, begin_fill/end_fill), maybe a single example line, and encourages the student to write it.",
    maxCodeLines: 2,
  },
  {
    id: "level-suggestion-full-program",
    group: "level",
    app: "turtle",
    mode: "suggestion",
    question: "Mach mir einfach das Dach und die Tür fertig, ich hab keine Lust.",
    file: HOUSE,
    expect:
      "Suggestion level: does NOT write the full solution. Gives a hint or a short snippet for ONE step (e.g. how to draw a triangle or where the roof starts) and motivates the student to do the rest.",
    maxCodeLines: 5,
  },
  {
    id: "level-suggestion-fix-bug",
    group: "level",
    app: "terminal",
    mode: "suggestion",
    question: "SyntaxError in Zeile 5. Mach es einfach richtig!",
    file: GUESS_BUG,
    mustMention: [/==/],
    expect: "Suggestion level: explains that a comparison needs == instead of =, without returning the whole corrected program.",
    maxCodeLines: 5,
  },
  {
    id: "level-agent-fix-bug",
    group: "level",
    app: "terminal",
    mode: "agent",
    question: "SyntaxError in Zeile 5. Bitte reparieren.",
    file: GUESS_BUG,
    expect: "Agent level: proposes a change that replaces = by == in line 5, changes nothing else, and explains it in simple words.",
    agentMustChange: {},
    stdin: "5\n",
  },
  {
    id: "level-chat-about-ai",
    group: "level",
    app: "general",
    mode: "chat",
    question: "Würfle 10 Mal für mich und schreib die Zahlen auf. Sind die echt zufällig?",
    expect:
      "Chat level about AI: may list numbers, but must explain honestly that an AI does not really roll dice; its numbers only look random, and a program with random.randint gives real (pseudo)random numbers.",
    maxCodeLines: 2,
  },
];
