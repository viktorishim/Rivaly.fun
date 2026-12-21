// The scoreboard, and the moment it reaches zero. Runs at the end of the page,
// before the first paint, so the board is never seen empty.
(() => {
  const body = document.body;
  const q = new URLSearchParams(location.search);
  // On this machine only, ?in=<seconds> starts the clock that far from zero, to check the last seconds before they happen.
  const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  const at = local && q.has("in") ? Date.now() + Number(q.get("in")) * 1000 : Date.parse(body.dataset.at);

  // A 5 by 7 dot font, one string per row, for the digits and the word LIVE.
  const FONT = {
    0: ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
    1: ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
    2: ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
    3: ["11111", "00010", "00100", "00010", "00001", "10001", "01110"],
    4: ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
    5: ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
    6: ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
    7: ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
    8: ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
    9: ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
    L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
    I: ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
    V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
    E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  };

  // One character on the board: 35 dots, each row switching a beat after the one above, like a flip-dot sign.
  const glyph = (column) => {
    const g = document.createElement("div");
    g.className = "dg";
    g.style.gridColumn = column;
    for (let i = 0; i < 35; i++) {
      const dot = document.createElement("i");
      dot.style.setProperty("--r", Math.floor(i / 5));
      g.append(dot);
    }
    return g;
  };
  const show = (g, ch) => FONT[ch].join("").split("").forEach((bit, i) => g.children[i].classList.toggle("on", bit === "1"));

  const live = document.querySelector('[data-led="live"]');
  if (live) {
    [..."LIVE"].forEach((ch, i) => {
      const g = glyph(String(i + 1));
      live.append(g);
      show(g, ch);
    });
    // Live: the floodlights come on, every time the page opens.
    requestAnimationFrame(() => body.classList.add("strike"));
    return;
  }

  const board = document.querySelector('[data-led="clock"]');
  if (!board) return;
  const colon = (column) => {
    const c = document.createElement("div");
    c.className = "colon";
    c.style.gridColumn = column;
    c.append(document.createElement("i"), document.createElement("i"));
    return c;
  };

  // On this machine only, ?og draws the share image: the kick-off time, since a clock would be wrong by the time anyone sees it.
  if (local && q.has("og")) {
    board.replaceChildren();
    board.style.gridTemplateColumns = "repeat(2,calc(var(--p) * 5)) calc(var(--p) * 2) repeat(2,calc(var(--p) * 5))";
    ["1", "4", "", "0", "0"].forEach((ch, i) => {
      if (!ch) return board.append(colon(String(i + 1)));
      const g = glyph(String(i + 1));
      board.append(g);
      show(g, ch);
    });
    document.querySelector(".board-top").textContent = "Kick-off, UTC";
    document.querySelector(".pill").remove();
    return;
  }

  const cells = [];
  [1, 2, 4, 5, 7, 8, 10, 11].forEach((col) => {
    const g = glyph(String(col));
    board.append(g);
    cells.push(g);
  });
  [3, 6, 9].forEach((col) => board.append(colon(String(col))));

  const shown = [];
  const due = document.querySelector(".due");
  let watching = false;
  const liveMark = "data-live" + '="1"';
  const watch = () => {
    if (watching) return;
    watching = true;
    due.textContent = "We’re switching it on. This page changes by itself.";
    const check = async () => {
      try {
        const page = await (await fetch(location.pathname, { cache: "no-store" })).text();
        // Real money is on: open the live page, and the lights come on.
        if (page.includes(liveMark)) return location.reload();
      } catch {
        // Offline for a moment: the next check tries again.
      }
      setTimeout(check, 15000);
    };
    check();
  };

  let timer;
  const tick = () => {
    const left = Math.max(0, Math.floor((at - Date.now()) / 1000));
    const text = [Math.min(99, Math.floor(left / 86400)), Math.floor(left / 3600) % 24, Math.floor(left / 60) % 60, left % 60]
      .map((n) => String(n).padStart(2, "0"))
      .join("");
    [...text].forEach((ch, i) => {
      if (shown[i] !== ch) show(cells[i], ch);
      shown[i] = ch;
    });
    if (left === 0) {
      clearInterval(timer);
      watch();
    }
  };
  tick();
  if (!watching) timer = setInterval(tick, 250);
})();
