/**
 * Reads the public API of python-modules/pylearn.py by importing it with python3.
 * Used by the reference tests and by the AI eval to check that the AI only names commands that exist.
 */
import { spawnSync } from "node:child_process";

export interface PylearnApi {
  /** Public module-level functions and classes, e.g. "show", "Turtle", "scene". */
  functions: string[];
  /** Public Turtle methods including aliases, e.g. "forward", "fd". */
  turtle: string[];
  /** Public Figure methods, e.g. "line", "bar". */
  figure: string[];
}

const SCRIPT = `
import inspect, json, pylearn
funcs = [n for n, o in vars(pylearn).items()
         if not n.startswith("_") and (inspect.isfunction(o) or inspect.isclass(o))
         and getattr(o, "__module__", "") == "pylearn"]
pub = lambda c: [n for n in dir(c) if not n.startswith("_")]
print(json.dumps({"functions": funcs, "turtle": pub(pylearn.Turtle), "figure": pub(pylearn.Figure)}))
`;

export function pylearnApi(modulesDir: string): PylearnApi {
  const r = spawnSync("python3", ["-c", SCRIPT], {
    encoding: "utf8",
    timeout: 10_000,
    env: { ...process.env, PYTHONPATH: modulesDir },
  });
  if (r.status !== 0) throw new Error(`could not read the pylearn API:\n${r.stderr}`);
  return JSON.parse(r.stdout) as PylearnApi;
}
