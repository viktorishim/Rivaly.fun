import test from "node:test";
import assert from "node:assert/strict";
import { movedNodesScript } from "./moved-nodes.ts";

// Just enough of a page: a real browser's rules for removeChild and insertBefore.
class FakeNode {
  nodeType = 1;
  parentNode: FakeNode | null = null;
  kids: FakeNode[] = [];
  name: string;
  constructor(name: string) {
    this.name = name;
  }
  removeChild(c: FakeNode): FakeNode {
    if (c.parentNode !== this) throw new Error("NotFoundError");
    this.kids.splice(this.kids.indexOf(c), 1);
    c.parentNode = null;
    return c;
  }
  insertBefore(n: FakeNode, r: FakeNode | null): FakeNode {
    if (r && r.parentNode !== this) throw new Error("NotFoundError");
    n.parentNode?.removeChild(n);
    this.kids.splice(r ? this.kids.indexOf(r) : this.kids.length, 0, n);
    n.parentNode = this;
    return n;
  }
  get order() {
    return this.kids.map((k) => k.name).join("");
  }
}
new Function("Node", movedNodesScript)(FakeNode);

const page = () => {
  const [root, a, b, c] = ["root", "a", "b", "c"].map((n) => new FakeNode(n));
  for (const n of [a, b, c]) root.insertBefore(n, null);
  return { root, a, b, c };
};

test("ordinary changes are exactly as before", () => {
  const { root, a, b } = page();
  assert.equal(root.removeChild(b), b);
  assert.equal(root.order, "ac");
  root.insertBefore(b, a);
  assert.equal(root.order, "bac");
});

test("text wrapped by a translator is removed with its wrapper", () => {
  const { root, b, c } = page();
  const font = new FakeNode("F");
  root.insertBefore(font, c);
  font.insertBefore(b, null);
  assert.equal(root.order, "aFc");
  root.insertBefore(new FakeNode("x"), b);
  assert.equal(root.order, "axFc");
  root.removeChild(b);
  assert.equal(root.order, "axc");
});

test("text that's gone is no longer an error", () => {
  const { root, b } = page();
  root.removeChild(b);
  assert.doesNotThrow(() => root.removeChild(b));
  root.insertBefore(new FakeNode("x"), b);
  assert.equal(root.order, "acx");
});
