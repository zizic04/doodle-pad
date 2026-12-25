// The standalone page a 笔记本 opens as. Everything it needs lives in this
// one file: page pictures, the binding, the reader, and the editable draft.
//   mode "top"  — bound along the top, pages flip up over the binding
//   mode "left" — bound along the left, pages flip over to the left
//   mode "book" — a hardbound book, read as two-page spreads

type ViewerInput = {
  title: string;
  kind: string;
  kindLabel: string;
  mode: "top" | "left" | "book";
  width: number;
  height: number;
  pages: string[];
  overlay: string;
  marginTop: number;
  marginLeft: number;
  sheet: string;
  desk: string;
  dark: boolean;
  docScript: string;
};

function escapeHtml(text: string) {
  return text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

function safeJson(value: unknown) {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

const STYLE = `
*{box-sizing:border-box;margin:0}
html,body{height:100%}
body{background:var(--desk);color:var(--ink);font-family:"PingFang SC","Hiragino Sans GB","Microsoft YaHei",system-ui,sans-serif;--mono:"SF Mono",ui-monospace,Menlo,Consolas,"PingFang SC",monospace;overflow:hidden;-webkit-font-smoothing:antialiased}
body::before{content:"";position:fixed;inset:0;pointer-events:none;opacity:.22;mix-blend-mode:multiply;background-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='200' height='200'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='.8' numOctaves='3' stitchTiles='stitch'/></filter><rect width='100%' height='100%' filter='url(%23n)' opacity='.5'/></svg>")}
body.dark::before{mix-blend-mode:soft-light}
body:not(.dark){background-image:radial-gradient(rgba(21,21,21,.16) 1.2px,transparent 1.4px);background-size:22px 22px}
body:not(.dark)::before{display:none}
header{position:fixed;top:0;left:0;right:0;display:flex;justify-content:space-between;align-items:center;padding:16px 22px;z-index:5;pointer-events:none}
header h1{font-size:18px;font-weight:700;letter-spacing:.04em;background:var(--card);border:2px solid var(--line);border-radius:12px;padding:6px 14px 6px 10px;box-shadow:3px 4px 0 var(--line);transform:rotate(-1.2deg);display:flex;align-items:center;gap:9px;max-width:60vw;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
header h1 i{font-style:normal;display:inline-grid;place-items:center;width:28px;height:28px;flex:none;background:#6667ab;color:#fff;border:2px solid #151515;border-radius:7px;font-size:17px;transform:rotate(-6deg)}
header .count{font-family:var(--mono);font-size:11px;letter-spacing:.16em;text-transform:uppercase;font-variant-numeric:tabular-nums;opacity:.85}
#stage{position:fixed;inset:0;display:grid;place-items:center;padding:44px 0 92px;perspective:4200px;perspective-origin:50% 30%}
.book{position:relative;width:var(--bw);height:var(--bh);transform-style:preserve-3d}
.back{position:absolute;border-radius:6px;background:var(--cover);border:2px solid var(--line);box-shadow:6px 10px 0 var(--hard)}
.page{position:absolute;left:var(--ml);top:var(--mt);width:var(--pw);height:var(--ph);transform-style:preserve-3d;transition:transform .45s cubic-bezier(.3,.7,.2,1),filter .45s;will-change:transform}
.mode-top .page{transform-origin:50% 0}
.mode-left .page{transform-origin:0 50%}
.face{position:absolute;inset:0;backface-visibility:hidden;-webkit-backface-visibility:hidden;border-radius:2px}
.face img{display:block;width:100%;height:100%;border-radius:inherit;user-select:none;-webkit-user-drag:none}
.front{box-shadow:0 1px 0 rgba(60,40,24,.16),1px 0 0 rgba(60,40,24,.1),0 2px 6px rgba(50,34,20,.08)}
.backside{background:var(--paperBack);box-shadow:inset 0 0 40px rgba(0,0,0,.08)}
.mode-top .backside{transform:rotateX(180deg)}
.mode-left .backside{transform:rotateY(180deg)}
.page.off{visibility:hidden}
.mode-top .page.flip{animation:flipUp .78s cubic-bezier(.45,.05,.25,1) forwards}
.mode-top .page.unflip{animation:flipDown .78s cubic-bezier(.45,.05,.25,1) forwards}
.mode-left .page.flip{animation:flipLeft .8s cubic-bezier(.45,.05,.25,1) forwards}
.mode-left .page.unflip{animation:flipRight .8s cubic-bezier(.45,.05,.25,1) forwards}
@keyframes flipUp{0%{transform:rotateX(0)}12%{transform:rotateX(14deg)}100%{transform:rotateX(180deg)}}
@keyframes flipDown{0%{transform:rotateX(180deg)}88%{transform:rotateX(-6deg)}100%{transform:rotateX(0)}}
@keyframes flipLeft{0%{transform:rotateY(0)}12%{transform:rotateY(-14deg)}100%{transform:rotateY(-180deg)}}
@keyframes flipRight{0%{transform:rotateY(-180deg)}88%{transform:rotateY(6deg)}100%{transform:rotateY(0)}}
.page.flip .face{animation:fadeOut .8s linear forwards}
.page.unflip .face{animation:fadeIn .8s linear forwards}
@keyframes fadeOut{0%,76%{opacity:1}100%{opacity:0}}
@keyframes fadeIn{0%{opacity:0}22%,100%{opacity:1}}
.binding{position:absolute;left:0;top:0;width:var(--bw);height:var(--bh);pointer-events:none;transform:translateZ(2px)}
.hit{position:absolute;top:0;bottom:0;width:50%;z-index:3;background:none;border:0;cursor:pointer;-webkit-tap-highlight-color:transparent}
.hit.prev{left:0;cursor:w-resize}.hit.next{right:0;cursor:e-resize}
.mode-book .board{position:absolute;top:-10px;bottom:-10px;width:calc(var(--pw) + 12px);background:var(--cover);border:2px solid var(--line);box-shadow:6px 10px 0 var(--hard)}
.mode-book .board.l{left:-12px;border-radius:6px 2px 2px 6px}
.mode-book .board.r{left:var(--pw);border-radius:2px 6px 6px 2px}
.mode-book .spine{position:absolute;left:calc(var(--pw) - 6px);width:12px;top:-12px;bottom:-12px;background:linear-gradient(90deg,rgba(0,0,0,.3),rgba(255,255,255,.1),rgba(0,0,0,.3));border-radius:3px}
.mode-book .endpaper{position:absolute;top:0;width:var(--pw);height:var(--ph);background:var(--endpaper)}
.mode-book .endpaper.l{left:0;box-shadow:inset -30px 0 40px -20px rgba(40,28,18,.35)}
.mode-book .endpaper.r{left:var(--pw);box-shadow:inset 30px 0 40px -20px rgba(40,28,18,.35)}
.leaf{position:absolute;top:0;left:var(--pw);width:var(--pw);height:var(--ph);transform-origin:0 50%;transform-style:preserve-3d;transition:transform .9s cubic-bezier(.5,.08,.2,1)}
.leaf.turned{transform:rotateY(-180deg)}
.leaf .face{border-radius:0 2px 2px 0;background:var(--paper)}
.leaf .face.verso{transform:rotateY(180deg);border-radius:2px 0 0 2px}
.leaf .face::after{content:"";position:absolute;inset:0;pointer-events:none}
.leaf .face.recto::after{background:linear-gradient(90deg,rgba(40,28,18,.24),rgba(40,28,18,.06) 5%,transparent 11%)}
.leaf .face.verso::after{background:linear-gradient(270deg,rgba(40,28,18,.24),rgba(40,28,18,.06) 5%,transparent 11%)}
.leaf .face.blank{background:var(--endpaper)}
nav{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);display:flex;gap:6px;align-items:center;padding:6px;border-radius:14px;background:var(--card);border:2px solid var(--line);box-shadow:3px 4px 0 var(--line);z-index:6}
nav button{font:inherit;font-size:13px;color:var(--ink);background:none;border:2px solid transparent;border-radius:10px;height:36px;padding:0 14px;cursor:pointer;transition:transform .12s,box-shadow .12s}
nav button:hover{background:var(--hover)}
nav button:active{transform:translateY(1px)}
nav button:disabled{opacity:.3;cursor:default;background:none}
nav #next{background:#151515;color:#fff;border-color:#151515;box-shadow:2px 2px 0 #6667ab}
nav #next:disabled{background:none;color:var(--ink);border-color:transparent;box-shadow:none}
nav #mode{background:#e0e0f0;color:#151515;border-color:#151515;box-shadow:2px 2px 0 #151515}
nav #save{background:#fff;color:#151515;border-color:#151515;box-shadow:2px 2px 0 #151515}
nav .sep{width:2px;height:20px;background:var(--line);opacity:.18;margin:0 2px}
nav .pos{min-width:64px;text-align:center;font-family:var(--mono);font-size:11px;letter-spacing:.12em;opacity:.75;font-variant-numeric:tabular-nums}
#scroll{position:fixed;inset:0;overflow-y:auto;padding:84px 16px 110px;display:none}
body.scrolling #scroll{display:block}
body.scrolling #stage,body.scrolling header .count{display:none}
.sheet{position:relative;margin:0 auto 56px;width:min(var(--sw),100%)}
.sheet .pic{position:absolute;display:block;height:auto;border-radius:2px;filter:drop-shadow(5px 8px 0 var(--hard))}
.sheet .over{position:absolute;inset:0;width:100%;height:100%}
.sheet .num{position:absolute;right:0;bottom:-26px;font-family:var(--mono);font-size:11px;letter-spacing:.14em;opacity:.8}
footer{position:fixed;right:22px;bottom:22px;z-index:4;pointer-events:none;background:var(--card);color:var(--ink);border:2px solid var(--line);border-radius:12px;font-size:12px;line-height:1.5;padding:9px 13px;max-width:200px;transform:rotate(1.5deg);box-shadow:3px 4px 0 var(--line)}
@media (max-width:900px){footer{display:none}header{padding:14px 16px}}
@media (prefers-reduced-motion:reduce){.page.flip,.page.unflip,.page.flip .face,.page.unflip .face{animation-duration:.01s}.leaf{transition-duration:.01s}}
`;

const SCRIPT = `
(function(){
  var cfg = window.__NOTEBOOK__;
  var n = cfg.pages.length;
  var mode = cfg.mode;
  var isBook = mode === "book";
  var book = document.getElementById("book");
  var hitPrev = document.getElementById("hitPrev");
  var pos = document.getElementById("pos");
  var count = document.getElementById("count");
  var prevBtn = document.getElementById("prev");
  var nextBtn = document.getElementById("next");
  var root = document.documentElement.style;
  var busy = false;
  document.body.classList.add("mode-" + mode);

  function face(cls, src, alt){
    var div = document.createElement("div");
    div.className = "face " + cls;
    if (src) {
      var img = document.createElement("img");
      img.alt = alt || ""; img.draggable = false; img.src = src;
      div.appendChild(img);
    }
    return div;
  }
  function add(node){ book.insertBefore(node, hitPrev); return node; }

  /* ---------- a pad bound on one edge: top or left ---------- */
  var index = 0;
  var pages = [];
  var backCover = null;
  function buildStack(){
    backCover = document.createElement("div");
    backCover.className = "back";
    book.insertBefore(backCover, book.firstChild);
    cfg.pages.forEach(function(src, i){
      var page = document.createElement("div");
      page.className = "page";
      page.appendChild(face("front", src, "第 " + (i + 1) + " 页"));
      page.appendChild(face("backside"));
      pages.push(add(page));
    });
    if (cfg.overlay) {
      var over = document.createElement("img");
      over.className = "binding"; over.alt = ""; over.src = cfg.overlay;
      add(over);
    }
  }
  function layoutStack(){
    var room = 24;
    var availW = Math.max(200, window.innerWidth - 48);
    var availH = Math.max(200, window.innerHeight - 190);
    var fullW = cfg.width + cfg.marginLeft, fullH = cfg.height + cfg.marginTop;
    var s = Math.min((availW - room) / fullW, (availH - room) / fullH);
    var pw = cfg.width * s, ph = cfg.height * s, ml = cfg.marginLeft * s, mt = cfg.marginTop * s;
    root.setProperty("--pw", pw + "px");
    root.setProperty("--ph", ph + "px");
    root.setProperty("--ml", ml + "px");
    root.setProperty("--mt", mt + "px");
    root.setProperty("--bw", fullW * s + "px");
    root.setProperty("--bh", fullH * s + "px");
    backCover.style.cssText = mode === "top"
      ? "left:" + (ml - pw * 0.012) + "px;top:" + mt + "px;width:" + pw * 1.024 + "px;height:" + (ph + 22) + "px"
      : "left:" + ml + "px;top:" + (mt - ph * 0.012) + "px;width:" + (pw + 22) + "px;height:" + ph * 1.024 + "px";
  }
  function paintStack(){
    pages.forEach(function(page, i){
      var depth = i - index;
      page.style.zIndex = String(n - i);
      if (depth < 0) {
        if (!page.classList.contains("flip")) page.classList.add("off");
        return;
      }
      page.classList.remove("off");
      if (depth > 5) { page.classList.add("off"); return; }
      var d = Math.min(depth, 4);
      if (!page.classList.contains("unflip")) {
        page.style.transform = mode === "top"
          ? "translateY(" + d * 4 + "px) translateZ(" + -d + "px)"
          : "translateX(" + d * 4 + "px) translateZ(" + -d + "px)";
      }
      page.style.filter = depth ? "brightness(" + (1 - d * 0.025) + ")" : "";
    });
    pos.textContent = (index + 1) + " / " + n;
    count.textContent = "第 " + (index + 1) + " 页，共 " + n + " 页";
    prevBtn.disabled = index <= 0;
    nextBtn.disabled = index >= n - 1;
  }
  function goStack(step){
    var target = index + step;
    if (busy || target < 0 || target >= n) return;
    busy = true;
    if (step > 0) {
      var page = pages[index];
      page.style.transform = "";
      page.classList.add("flip");
      index = target;
      paintStack();
      setTimeout(function(){ page.classList.remove("flip"); page.classList.add("off"); busy = false; }, 800);
    } else {
      index = target;
      var back = pages[index];
      back.style.transform = "";
      back.classList.remove("off");
      back.classList.add("unflip");
      paintStack();
      setTimeout(function(){ back.classList.remove("unflip"); paintStack(); busy = false; }, 800);
    }
  }

  /* ---------- a hardbound book, read in spreads ---------- */
  var leaves = [];
  var turned = 0;
  var maxTurn = 0;
  function buildBook(){
    ["board l","board r","spine","endpaper l","endpaper r"].forEach(function(cls){
      var div = document.createElement("div");
      div.className = cls;
      add(div);
    });
    var total = Math.ceil(n / 2);
    for (var i = 0; i < total; i++) {
      var leaf = document.createElement("div");
      leaf.className = "leaf";
      leaf.appendChild(face("recto", cfg.pages[2 * i], "第 " + (2 * i + 1) + " 页"));
      var verso = cfg.pages[2 * i + 1];
      leaf.appendChild(face("verso" + (verso ? "" : " blank"), verso, "第 " + (2 * i + 2) + " 页"));
      leaves.push(add(leaf));
    }
    maxTurn = n % 2 === 0 ? total : total - 1;
  }
  function layoutBook(){
    var availW = Math.max(200, window.innerWidth - 64);
    var availH = Math.max(200, window.innerHeight - 200);
    var s = Math.min(availW / (cfg.width * 2 + 40), availH / (cfg.height + 30));
    root.setProperty("--pw", cfg.width * s + "px");
    root.setProperty("--ph", cfg.height * s + "px");
    root.setProperty("--bw", cfg.width * s * 2 + "px");
    root.setProperty("--bh", cfg.height * s + "px");
  }
  function paintBook(){
    leaves.forEach(function(leaf, i){
      var isTurned = i < turned;
      leaf.classList.toggle("turned", isTurned);
      if (!leaf.dataset.moving) leaf.style.zIndex = String(isTurned ? 10 + i : 10 + leaves.length - i);
    });
    var shown = [];
    if (turned > 0) shown.push(turned * 2);
    if (turned * 2 + 1 <= n) shown.push(turned * 2 + 1);
    var label = shown.length > 1 ? shown[0] + "–" + shown[1] : String(shown[0]);
    pos.textContent = label + " / " + n;
    count.textContent = "第 " + label + " 页，共 " + n + " 页";
    prevBtn.disabled = turned <= 0;
    nextBtn.disabled = turned >= maxTurn;
  }
  function goBook(step){
    var target = turned + step;
    if (target < 0 || target > maxTurn) return;
    var leaf = leaves[step > 0 ? turned : target];
    leaf.dataset.moving = "1";
    leaf.style.zIndex = "999";
    turned = target;
    paintBook();
    setTimeout(function(){ delete leaf.dataset.moving; paintBook(); }, 920);
  }

  if (isBook) buildBook(); else buildStack();
  function layout(){ if (isBook) layoutBook(); else layoutStack(); }
  function paint(){ if (isBook) paintBook(); else paintStack(); }
  function go(step){ if (isBook) goBook(step); else goStack(step); }

  hitPrev.onclick = function(){ go(-1); };
  document.getElementById("hitNext").onclick = function(){ go(1); };
  prevBtn.onclick = function(){ go(-1); };
  nextBtn.onclick = function(){ go(1); };
  document.addEventListener("keydown", function(e){
    if (document.body.classList.contains("scrolling")) return;
    if (["ArrowRight","ArrowDown","PageDown"," ","Enter"].indexOf(e.key) >= 0) { e.preventDefault(); go(1); }
    if (["ArrowLeft","ArrowUp","PageUp","Backspace"].indexOf(e.key) >= 0) { e.preventDefault(); go(-1); }
  });
  var touch = null;
  var stage = document.getElementById("stage");
  stage.addEventListener("touchstart", function(e){ var t = e.touches[0]; touch = { x: t.clientX, y: t.clientY }; }, { passive: true });
  stage.addEventListener("touchend", function(e){
    if (!touch) return;
    var t = e.changedTouches[0];
    var dx = t.clientX - touch.x, dy = t.clientY - touch.y;
    touch = null;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < 36) return;
    if (Math.abs(dy) > Math.abs(dx)) go(dy < 0 ? 1 : -1); else go(dx < 0 ? 1 : -1);
  });

  var scroll = document.getElementById("scroll");
  var built = false;
  document.getElementById("mode").onclick = function(){
    var on = !document.body.classList.contains("scrolling");
    if (on && !built) {
      built = true;
      var fullW = cfg.width + cfg.marginLeft, fullH = cfg.height + cfg.marginTop;
      cfg.pages.forEach(function(src, i){
        var sheet = document.createElement("div");
        sheet.className = "sheet";
        sheet.style.aspectRatio = fullW + " / " + fullH;
        var pic = document.createElement("img");
        pic.className = "pic"; pic.alt = "第 " + (i + 1) + " 页"; pic.src = src;
        pic.style.left = (cfg.marginLeft / fullW * 100) + "%";
        pic.style.top = (cfg.marginTop / fullH * 100) + "%";
        pic.style.width = (cfg.width / fullW * 100) + "%";
        sheet.appendChild(pic);
        if (cfg.overlay) {
          var over = document.createElement("img");
          over.className = "over"; over.alt = ""; over.src = cfg.overlay;
          sheet.appendChild(over);
        }
        var num = document.createElement("span");
        num.className = "num"; num.textContent = (i + 1) + " / " + n;
        sheet.appendChild(num);
        scroll.appendChild(sheet);
      });
    }
    document.body.classList.toggle("scrolling", on);
    this.textContent = on ? "翻页看" : "平铺看";
    if (on) {
      var at = isBook ? Math.max(0, turned * 2 - 1) : index;
      var target = scroll.children[at];
      if (target) scroll.scrollTop = target.offsetTop - 84;
    }
  };
  document.getElementById("save").onclick = function(){
    var text = document.getElementById("zhijian-doc").textContent;
    var blob = new Blob([text], { type: "application/json" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = cfg.title + ".json";
    a.click();
    setTimeout(function(){ URL.revokeObjectURL(a.href); }, 4000);
  };
  window.addEventListener("resize", layout);
  layout();
  paint();
})();
`;

export function notebookViewerHtml(input: ViewerInput) {
  const title = escapeHtml(input.title);
  const label = escapeHtml(input.kindLabel);
  const ink = input.dark ? "#f1eadf" : "#151515";
  const cover =
    input.mode === "book" ? (input.dark ? "#3a2a26" : "#5d3a33") : input.dark ? "#2b2520" : "#b49a74";
  const endpaper = input.dark ? "#2a2521" : "#e9dfcc";
  const paperBack = input.dark ? "#1f1c19" : shade(input.sheet, 0.94);
  const card = input.dark ? "#26221f" : "#ffffff";
  const line = input.dark ? "#f1eadf" : "#151515";
  const hard = input.dark ? "rgba(0,0,0,.55)" : "#151515";
  const hover = input.dark ? "rgba(255,255,255,.08)" : "rgba(35,35,35,.07)";
  const config = {
    title: input.title,
    mode: input.mode,
    width: input.width,
    height: input.height,
    pages: input.pages,
    overlay: input.overlay,
    marginTop: input.marginTop,
    marginLeft: input.marginLeft,
  };
  const sheetWidth = Math.min(input.width + input.marginLeft, 1100);
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="generator" content="纸间 · ${label}">
<title>${title} · ${label}</title>
<style>:root{--desk:${input.desk};--ink:${ink};--cover:${cover};--endpaper:${endpaper};--paper:${input.sheet};--paperBack:${paperBack};--card:${card};--line:${line};--hard:${hard};--hover:${hover};--sw:${sheetWidth}px}${STYLE}</style>
</head>
<body${input.dark ? ' class="dark"' : ""} data-kind="${escapeHtml(input.kind)}">
<header><h1><i>纸</i>${title}</h1><span class="count" id="count"></span></header>
<main id="stage">
  <div class="book" id="book">
    <button class="hit prev" id="hitPrev" aria-label="上一页"></button>
    <button class="hit next" id="hitNext" aria-label="下一页"></button>
  </div>
</main>
<section id="scroll"></section>
<nav>
  <button id="prev">上一页</button>
  <span class="pos" id="pos"></span>
  <button id="next">下一页</button>
  <span class="sep"></span>
  <button id="mode">平铺看</button>
  <button id="save" title="把这个网页或下载的原稿拖进纸间，就能接着改">下载原稿</button>
</nav>
<footer>纸间 · ${label}<br>把这个文件拖进纸间，可以接着改</footer>
${input.docScript}
<script>window.__NOTEBOOK__=${safeJson(config)};</script>
<script>${SCRIPT}</script>
</body>
</html>
`;
}

function shade(hex: string, factor: number) {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) return hex;
  const value = parseInt(match[1], 16);
  const channel = (shift: number) => Math.round(((value >> shift) & 255) * factor);
  return `rgb(${channel(16)},${channel(8)},${channel(0)})`;
}
