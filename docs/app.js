const LOGO_DIR = "assets/logos";

let daysManifest = null;
let selectedDay = null;
let calendarMonth = null; // "YYYY-MM"
let historyData = {};

function logoPath(team) {
  return `${LOGO_DIR}/${team}.png`;
}

function fmtPct(p) {
  if (p === null || p === undefined) return "—";
  return `${(p * 100).toFixed(1)}%`;
}

function fmtSigned(n, suffix = "") {
  if (n === null || n === undefined) return "—";
  const sign = n > 0 ? "+" : "";
  return `${sign}${n.toFixed(1)}${suffix}`;
}

function fmtClock(gametime) {
  const [h, m] = gametime.split(":").map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return gametime;
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

function fmtTipoff(gameday, gametime) {
  if (!gameday) return "";
  const d = new Date(`${gameday}T00:00:00`);
  const dateStr = isNaN(d) ? gameday : d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  return gametime ? `${dateStr} · ${fmtClock(gametime)} ET` : dateStr;
}

// Betting notation: the number a side gets, so a 2.5-point favorite is "−2.5".
function fmtLine(v) {
  if (v === null || v === undefined) return "—";
  if (Math.abs(v) < 0.05) return "PK";
  return `${v > 0 ? "+" : "−"}${Math.abs(v).toFixed(1)}`;
}

// A home-perspective margin (positive = home wins by that much) as "FAV −x".
function favoriteLine(homeMargin, game) {
  if (homeMargin === null || homeMargin === undefined) return "—";
  if (Math.abs(homeMargin) < 0.05) return "Pick'em";
  const fav = homeMargin > 0 ? game.home_team : game.away_team;
  return `${fav} ${fmtLine(-Math.abs(homeMargin))}`;
}

function gameOutcome(game) {
  if (!game.final) return null;
  const actualMargin = game.home_score - game.away_score;
  const suCorrect = (game.win_prob_home >= 0.5) === (actualMargin > 0);

  let atsCorrect = null;
  let push = false;
  if (game.spread_line !== null && game.ats_pick !== "N/A") {
    push = actualMargin === game.spread_line;
    if (!push) {
      const homeCovered = actualMargin > game.spread_line;
      atsCorrect = (game.ats_pick === "HOME") === homeCovered;
    }
  }
  return { suCorrect, atsCorrect, push, actualMargin };
}

const LEAGUE_SIZE = 30;
const MAX_REST = 7; // the export caps rest here

const MIN_TREND_POINTS = 3; // fewer snapshots than this is just noise, not a trend

function fmtLongDay(iso) {
  return new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
}

function fmtDay(iso) {
  return new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

// "DAL 70%" — whichever side the model favors at home win probability p.
function favoredLabel(p, game) {
  return p >= 0.5 ? `${game.home_team} ${Math.round(p * 100)}%` : `${game.away_team} ${Math.round((1 - p) * 100)}%`;
}

function trendEntries(game) {
  return (historyData[game.game_id] || []).filter((e) => e.win_prob_home !== null && e.win_prob_home !== undefined);
}

// One-line summary above the chart: where the model started, where it is now, and how the Vegas line moved.
function trendSummary(game) {
  const entries = trendEntries(game);
  if (entries.length < MIN_TREND_POINTS) return "";
  const first = entries[0];
  const last = entries[entries.length - 1];
  const lines = entries.filter((e) => e.spread_line !== null && e.spread_line !== undefined);
  const lineMove = lines.length
    ? ` · Vegas line ${favoriteLine(lines[0].spread_line, game)} (${fmtDay(lines[0].date)})${
        lines.length > 1 ? ` → ${favoriteLine(lines[lines.length - 1].spread_line, game)}` : ""}`
    : "";
  return `${favoredLabel(first.win_prob_home, game)} on ${fmtDay(first.date)} → ${favoredLabel(last.win_prob_home, game)} now${lineMove}`;
}

// The model's win probability for this game at every daily snapshot. Drawn at the element's
// real width (not a stretched viewBox) so text stays crisp. The area between the line and the
// 50% toss-up line is filled in whichever team's color the model favored at that point.
function drawTrend(el, game) {
  const width = el.clientWidth;
  if (!width) return; // collapsed: nothing to measure yet
  const entries = trendEntries(game);
  if (entries.length < MIN_TREND_POINTS) {
    el.innerHTML = `<p class="trend-empty">Not enough pre-game snapshots to chart yet: one is taken each day in the week before tip-off.</p>`;
    return;
  }

  const height = 168;
  const m = { left: 70, right: 74, top: 12, bottom: 26 };
  const days = entries.map((e) => new Date(`${e.date}T12:00:00`).getTime());
  const span = days[days.length - 1] - days[0] || 1;
  const x = (i) => m.left + ((days[i] - days[0]) / span) * (width - m.left - m.right);

  const vals = entries.map((e) => e.win_prob_home);
  const lo = Math.max(0, Math.min(...vals, 0.5) - 0.08);
  const hi = Math.min(1, Math.max(...vals, 0.5) + 0.08);
  const y = (v) => m.top + ((hi - v) / (hi - lo)) * (height - m.top - m.bottom);
  const midY = y(0.5);

  const home = game.home_color || "var(--good)";
  const away = game.away_color || "var(--bad)";
  const id = `trend-${game.game_id}`;
  const line = entries.map((e, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(e.win_prob_home).toFixed(1)}`).join("");
  const area = `${line}L${x(entries.length - 1).toFixed(1)},${midY.toFixed(1)}L${x(0).toFixed(1)},${midY.toFixed(1)}Z`;

  // Gridlines every 10 points (5 when the range is tight), labeled with the favored side's share.
  const step = hi - lo > 0.3 ? 0.1 : 0.05;
  let grid = "";
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) {
    if (Math.abs(v - 0.5) < 1e-9) continue;
    const gy = y(v).toFixed(1);
    grid += `<line class="trend-grid" x1="${m.left}" x2="${width - m.right}" y1="${gy}" y2="${gy}"/>`;
    grid += `<text class="trend-axis" x="${m.left - 9}" y="${gy}" dy="0.32em" text-anchor="end">${v > 0.5 ? game.home_team : game.away_team} ${Math.round(Math.max(v, 1 - v) * 100)}%</text>`;
  }

  // Date ticks: first, last, and evenly spaced ones in between that don't collide.
  let ticks = "";
  let lastTickX = -Infinity;
  entries.forEach((e, i) => {
    const tx = x(i);
    const isEnd = i === 0 || i === entries.length - 1;
    if (!isEnd && (tx - lastTickX < 70 || x(entries.length - 1) - tx < 70)) return;
    ticks += `<text class="trend-axis" x="${tx.toFixed(1)}" y="${height - 6}" text-anchor="middle">${fmtDay(e.date)}</text>`;
    lastTickX = tx;
  });

  const dots = entries.map((e, i) => {
    const v = e.win_prob_home;
    const isLast = i === entries.length - 1;
    return `<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="${isLast ? 5 : 3}" fill="${v >= 0.5 ? home : away}" class="trend-dot${isLast ? " is-last" : ""}"/>`;
  }).join("");

  // Hover targets: a full-height column per snapshot with a native tooltip.
  const hits = entries.map((e, i) => {
    const left = i ? (x(i - 1) + x(i)) / 2 : m.left;
    const right = i < entries.length - 1 ? (x(i) + x(i + 1)) / 2 : width - m.right;
    const tip = `${fmtDay(e.date)}: ${favoredLabel(e.win_prob_home, game)}${e.spread_line !== null && e.spread_line !== undefined ? ` · line ${favoriteLine(e.spread_line, game)}` : ""}`;
    return `<rect class="trend-hit" x="${left.toFixed(1)}" y="${m.top}" width="${Math.max(1, right - left).toFixed(1)}" height="${height - m.top - m.bottom}"><title>${tip}</title></rect>`;
  }).join("");

  const last = entries[entries.length - 1];
  const lastX = x(entries.length - 1);
  const lastY = y(last.win_prob_home);

  el.innerHTML = `
    <svg width="${width}" height="${height}" role="img" aria-label="Model win probability by day: ${trendSummary(game)}">
      <defs>
        <clipPath id="${id}-above"><rect x="0" y="0" width="${width}" height="${midY.toFixed(1)}"/></clipPath>
        <clipPath id="${id}-below"><rect x="0" y="${midY.toFixed(1)}" width="${width}" height="${height}"/></clipPath>
      </defs>
      ${grid}
      <rect x="${m.left - 3}" y="${m.top}" width="3" height="${(midY - m.top).toFixed(1)}" fill="${home}"/>
      <rect x="${m.left - 3}" y="${midY.toFixed(1)}" width="3" height="${(height - m.bottom - midY).toFixed(1)}" fill="${away}"/>
      <line class="trend-mid" x1="${m.left}" x2="${width - m.right}" y1="${midY.toFixed(1)}" y2="${midY.toFixed(1)}"/>
      <text class="trend-axis" x="${m.left - 9}" y="${midY.toFixed(1)}" dy="0.32em" text-anchor="end">50%</text>
      <path d="${area}" fill="${home}" opacity="0.22" clip-path="url(#${id}-above)"/>
      <path d="${area}" fill="${away}" opacity="0.22" clip-path="url(#${id}-below)"/>
      <path d="${line}" fill="none" stroke="${home}" stroke-width="2.5" stroke-linejoin="round" clip-path="url(#${id}-above)"/>
      <path d="${line}" fill="none" stroke="${away}" stroke-width="2.5" stroke-linejoin="round" clip-path="url(#${id}-below)"/>
      ${dots}
      <text class="trend-end" x="${(lastX + 10).toFixed(1)}" y="${lastY.toFixed(1)}" dy="0.35em">${favoredLabel(last.win_prob_home, game)}</text>
      ${ticks}
      ${hits}
    </svg>`;
}

// Charts draw when a card opens and redraw if its width changes (window resize, card going full-width).
const trendObserver = new ResizeObserver((items) => items.forEach(({ target }) => drawTrend(target, target.trendGame)));

// One head-to-head row: away value | away bar ◀ label ▶ home bar | home value.
// `share` is each bar's length (0–1); `edge` names the side with the advantage, or null.
function h2hRow(label, game, away, home, edge) {
  const bar = (side, s) => `
    <span class="h2h-bar is-${side}${edge === side ? " is-edge" : ""}" style="--team:${game[`${side}_color`] || "var(--text-secondary)"}">
      <i style="width:${Math.round(Math.max(0.04, s.share) * 100)}%"></i>
    </span>`;
  const val = (side, s) => `<span class="h2h-val is-${side}${edge === side ? " is-edge" : ""}">${s.text}${s.sub ? `<small>${s.sub}</small>` : ""}</span>`;
  return `<div class="h2h-row">${val("away", away)}${bar("away", away)}<span class="h2h-label">${label}</span>${bar("home", home)}${val("home", home)}</div>`;
}

function renderMatchup(game) {
  const d = game.detail;
  const ranked = (key, side) => {
    const rank = d[`${side}_${key}_rank`];
    return { text: d[`${side}_${key}`].toFixed(1), sub: ordinal(rank), share: (LEAGUE_SIZE + 1 - rank) / LEAGUE_SIZE, rank };
  };
  const row = (label, key, hasEdge = true) => {
    const a = ranked(key, "away"), h = ranked(key, "home");
    const edge = !hasEdge || a.rank === h.rank ? null : a.rank < h.rank ? "away" : "home";
    return h2hRow(label, game, a, h, edge);
  };

  const rest = (side) => ({
    text: d[`${side}_rest`] >= MAX_REST ? `${MAX_REST}+` : `${d[`${side}_rest`]}`,
    sub: d[`${side}_rest`] === 1 ? "day" : "days",
    share: d[`${side}_rest`] / MAX_REST,
  });
  const restEdge = d.home_rest === d.away_rest ? null : d.home_rest > d.away_rest ? "home" : "away";
  const tired = ["away", "home"].filter((s) => d[`${s}_b2b`]).map((s) => game[`${s}_team`]);

  return `
    <div class="h2h">
      <div class="h2h-head"><span>${game.away_team}</span><span>League rank entering the game</span><span>${game.home_team}</span></div>
      ${row("Offense <small>pts / 100 poss</small>", "off_rating")}
      ${row("Defense <small>pts allowed / 100</small>", "def_rating")}
      ${row("Pace <small>poss / 48 min</small>", "pace", false)}
      ${h2hRow("Rest <small>since last game</small>", game, rest("away"), rest("home"), restEdge)}
    </div>
    ${tired.length ? `<p class="h2h-note">Second night of a back-to-back: ${tired.join(" and ")}.</p>` : ""}`;
}

// Readable text color for a team-colored slab (black or white, whichever contrasts more).
function onColor(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
  if (!m) return "#fff";
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.35 ? "#0d1117" : "#fff";
}

function teamRow(game, side, won) {
  const team = game[side + "_team"];
  const color = game[side + "_color"] || "#3a4250";
  const loser = game.final && !won;
  return `
    <div class="team-row${loser ? " is-loser" : ""}" style="--team:${color};--on-team:${onColor(color)}">
      <img class="team-logo" src="${logoPath(team)}" alt="${team}" onerror="this.style.visibility='hidden'">
      <span class="team-abbr">${team}</span>
      ${game.final ? `<span class="team-score">${game[side + "_score"]}</span>` : ""}
    </div>`;
}

function renderGameCard(game) {
  const outcome = gameOutcome(game);
  const homeFavored = game.win_prob_home >= 0.5;
  const homePct = Math.round(game.win_prob_home * 100);
  const awayPct = 100 - homePct;

  const card = document.createElement("div");
  card.className = "game-card" + (game.final ? " is-final" : "");

  const awayWon = game.final && game.away_score > game.home_score;
  const homeWon = game.final && game.home_score > game.away_score;

  const cardTop = document.createElement("div");
  cardTop.className = "card-top";

  const teamsCol = document.createElement("div");
  teamsCol.className = "matchup-teams";
  teamsCol.innerHTML = teamRow(game, "away", awayWon) + teamRow(game, "home", homeWon);


  const tipoffTag = document.createElement("div");
  tipoffTag.className = "tipoff-tag" + (game.final ? " is-final" : "");
  tipoffTag.textContent = game.final ? "FINAL" : fmtTipoff(game.gameday, game.gametime);

  const headline = document.createElement("div");
  headline.className = "headline-stats";

  const winPick = homeFavored ? game.home_team : game.away_team;
  const winProb = homeFavored ? game.win_prob_home : 1 - game.win_prob_home;
  const winProbPct = Math.round(winProb * 100);
  // Once a game is over, a missed pick shouldn't keep glowing in the "confident" color.
  const winColorClass = outcome && !outcome.suCorrect ? "value-muted" : winProbPct >= 60 ? "value-lime" : "value-cyan";
  const winBadge = !outcome ? ""
    : outcome.suCorrect ? `<span class="badge-inline correct">HIT</span>`
    : `<span class="badge-inline incorrect">MISS</span>`;

  let atsHtml = "";
  if (game.spread_line !== null && game.ats_pick !== "N/A") {
    const pickHome = game.ats_pick === "HOME";
    const pickTeam = pickHome ? game.home_team : game.away_team;
    // spread_line is how much the home side is favored by, so home's betting line is its negative.
    const pickLine = pickHome ? -game.spread_line : game.spread_line;
    const edge = Math.abs(game.covers_by);
    const atsMissed = outcome && !outcome.push && !outcome.atsCorrect;
    const atsColorClass = atsMissed ? "value-muted" : edge >= 3 ? "value-lime" : "value-magenta";
    let badge = "";
    if (outcome) {
      if (outcome.push) badge = `<span class="badge-inline push">PUSH</span>`;
      else badge = outcome.atsCorrect
        ? `<span class="badge-inline correct">HIT</span>`
        : `<span class="badge-inline incorrect">MISS</span>`;
    }
    atsHtml = `
      <span class="ats-line ${atsColorClass}"><b>${pickTeam} ${fmtLine(pickLine)}</b> ATS${badge}</span>
      <span class="ats-edge">${edge.toFixed(1)}-pt edge</span>`;
  }

  headline.innerHTML = `
    <div class="win-prob ${winColorClass}">${winPick} ${winProbPct}<small>%</small></div>
    <div class="win-prob-label">Win probability${winBadge}</div>
  `;

  cardTop.appendChild(teamsCol);
  const strip = document.createElement("div");
  strip.className = "card-strip";
  strip.appendChild(tipoffTag);
  if (atsHtml) strip.insertAdjacentHTML("beforeend", atsHtml);
  cardTop.appendChild(headline);
  card.appendChild(cardTop);
  card.insertAdjacentHTML("beforeend", `
    <div class="prob-meter" aria-hidden="true">
      <span style="width:${awayPct}%;background:${game.away_color || "var(--text-secondary)"}"></span>
      <span style="width:${homePct}%;background:${game.home_color || "var(--text-primary)"}"></span>
    </div>`);
  card.appendChild(strip);

  const detailId = `detail-${(game.game_id || `${game.away_team}-${game.home_team}`).replace(/[^a-zA-Z0-9_-]/g, "")}`;

  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "expand-toggle";
  toggle.setAttribute("aria-expanded", "false");
  toggle.setAttribute("aria-controls", detailId);
  toggle.innerHTML = `<span class="chevron" aria-hidden="true">&#9656;</span><span>Deeper stats</span>`;
  toggle.addEventListener("click", () => {
    const expanded = card.classList.toggle("is-expanded");
    toggle.setAttribute("aria-expanded", String(expanded));
    const trend = detail.querySelector(".trend");
    if (expanded) trendObserver.observe(trend);
    else trendObserver.unobserve(trend);
  });
  card.appendChild(toggle);

  const detail = document.createElement("div");
  detail.id = detailId;
  detail.className = "card-detail";
  detail.innerHTML = `
    <div class="detail-grid">
      <div class="detail-item"><span class="detail-label">Vegas line</span><span class="detail-value">${favoriteLine(game.spread_line, game)}</span></div>
      <div class="detail-item"><span class="detail-label">Model's line</span><span class="detail-value">${favoriteLine(game.pred_margin_home, game)}</span></div>
      <div class="detail-item"><span class="detail-label">${game.home_team} cover chance <small>(ATS model)</small></span><span class="detail-value">${fmtPct(game.ats_cover_prob_home)}</span></div>
    </div>
    <h4 class="detail-heading">Matchup</h4>
    ${renderMatchup(game)}
    <h4 class="detail-heading">Model's view before tip-off</h4>
    <p class="trend-summary">${trendSummary(game)}</p>
    <div class="trend"></div>
  `;
  detail.querySelector(".trend").trendGame = game;
  card.appendChild(detail);

  return card;
}

function renderGames(payload) {
  document.getElementById("day-title").textContent = fmtLongDay(payload.date);
  const updated = new Date(daysManifest.generated);
  document.getElementById("last-updated").textContent =
    `Updated ${updated.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`;

  const list = document.getElementById("games-list");
  list.innerHTML = "";
  payload.games.forEach((game) => list.appendChild(renderGameCard(game)));
}

async function loadDay(date) {
  selectedDay = date;
  renderDayNav();
  const loadingScreen = document.getElementById("loading-screen");
  const gamesList = document.getElementById("games-list");
  const status = document.getElementById("console-status");

  // First load: nothing on screen yet, so the full loading state is the content.
  // Switching days after that: keep the current cards visible (dimmed) instead of
  // wiping to blank — the fetch is a local JSON file and typically resolves fast.
  const hasExistingContent = gamesList.children.length > 0;

  status.textContent = "";
  if (hasExistingContent) {
    gamesList.classList.add("is-refreshing");
  } else {
    loadingScreen.hidden = false;
  }

  try {
    const res = await fetch(`data/predictions/${date}.json`, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const payload = await res.json();
    if (date !== selectedDay) return; // a later click already moved on
    renderGames(payload);
  } catch (err) {
    console.error(err);
    if (date !== selectedDay) return;
    status.textContent = `Couldn't load ${fmtDay(date)} — data may not be generated yet.`;
  } finally {
    if (date === selectedDay) {
      loadingScreen.hidden = true;
      gamesList.classList.remove("is-refreshing");
    }
  }
}

// Prev/next step between days that have games, so they skip the empty ones.
function stepDay(step) {
  const { days } = daysManifest;
  return days[days.findIndex((d) => d.date === selectedDay) + step]?.date;
}

function renderDayNav() {
  document.getElementById("day-toggle").textContent =
    new Date(`${selectedDay}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  document.getElementById("day-prev").disabled = !stepDay(-1);
  document.getElementById("day-next").disabled = !stepDay(1);
  calendarMonth = selectedDay.slice(0, 7);
  renderCalendar();
}

function seasonMonths() {
  return [...new Set(daysManifest.days.map((d) => d.date.slice(0, 7)))];
}

function renderCalendar() {
  const months = seasonMonths();
  document.getElementById("month-prev").disabled = calendarMonth === months[0];
  document.getElementById("month-next").disabled = calendarMonth === months[months.length - 1];

  const [year, month] = calendarMonth.split("-").map(Number);
  const first = new Date(year, month - 1, 1);
  document.getElementById("cal-month").textContent = first.toLocaleDateString(undefined, { month: "long", year: "numeric" });

  const gamesOn = new Map(daysManifest.days.map((d) => [d.date, d.games]));
  const grid = document.getElementById("cal-days");
  grid.replaceChildren();
  for (let day = 1; day <= new Date(year, month, 0).getDate(); day++) {
    const date = `${calendarMonth}-${String(day).padStart(2, "0")}`;
    const games = gamesOn.get(date) || 0;
    const upNext = date === daysManifest.current_day;
    const label = games ? `${games} game${games === 1 ? "" : "s"}` : "no games";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cal-day" + (upNext ? " is-up-next" : "");
    btn.disabled = !games;
    btn.setAttribute("aria-label", `${fmtLongDay(date)}, ${label}${upNext ? ", up next" : ""}`);
    btn.setAttribute("aria-pressed", String(date === selectedDay));
    btn.innerHTML = `${day}<small>${games ? label : ""}</small>`;
    if (day === 1) btn.style.gridColumnStart = first.getDay() + 1;
    btn.addEventListener("click", () => {
      toggleCalendar(false);
      document.getElementById("day-toggle").focus();
      loadDay(date);
    });
    grid.appendChild(btn);
  }
}

function toggleCalendar(open) {
  document.getElementById("calendar").hidden = !open;
  document.getElementById("day-toggle").setAttribute("aria-expanded", String(open));
}

function stepMonth(step) {
  const months = seasonMonths();
  calendarMonth = months[months.indexOf(calendarMonth) + step];
  renderCalendar();
}

async function initConsole() {
  const [manifestRes, historyRes] = await Promise.all([
    fetch("data/days.json", { cache: "no-store" }),
    fetch("data/history.json", { cache: "no-store" }).catch(() => null),
  ]);
  daysManifest = await manifestRes.json();
  historyData = historyRes && historyRes.ok ? await historyRes.json() : {};

  const onClick = (id, handler) => document.getElementById(id).addEventListener("click", handler);
  onClick("day-prev", () => loadDay(stepDay(-1)));
  onClick("day-next", () => loadDay(stepDay(1)));
  onClick("day-toggle", () => toggleCalendar(document.getElementById("calendar").hidden));
  onClick("month-prev", () => stepMonth(-1));
  onClick("month-next", () => stepMonth(1));

  await loadDay(daysManifest.current_day);
}

function renderScorecard(scorecard) {
  const container = document.getElementById("scorecard-cards");
  container.innerHTML = "";

  const cards = [
    { label: "Games Scored", value: scorecard.games_played },
    { label: "Straight-Up Record", value: scorecard.straight_up_record },
    { label: "Straight-Up Accuracy", value: fmtPct(scorecard.straight_up_pct), meter: scorecard.straight_up_pct },
    { label: "ATS Record", value: scorecard.ats_record },
    { label: "ATS Accuracy", value: fmtPct(scorecard.ats_pct), meter: scorecard.ats_pct },
  ];

  cards.forEach(({ label, value, meter }) => {
    const el = document.createElement("div");
    el.className = "stat-card";
    const bar = meter === null || meter === undefined ? ""
      : `<div class="stat-meter" title="Dashed mark = 50%, a coin flip"><span style="width:${(meter * 100).toFixed(1)}%"></span></div>`;
    el.innerHTML = `<div class="stat-value">${value}</div><div class="stat-label">${label}</div>${bar}`;
    container.appendChild(el);
  });

  const SMALL_SAMPLE_THRESHOLD = 200; // roughly the first month — ATS variance stays wide below this
  const caveat = document.getElementById("scorecard-caveat");
  if (scorecard.games_played > 0 && scorecard.games_played < SMALL_SAMPLE_THRESHOLD) {
    caveat.textContent = `Small sample (${scorecard.games_played} game${scorecard.games_played === 1 ? "" : "s"}) — these numbers will be noisy until more of the season is in the books.`;
    caveat.hidden = false;
  } else {
    caveat.hidden = true;
  }
}

// Data names a season by its ending year: 2026 is 2025-26.
function seasonLabel(year) {
  return `${year - 1}–${String(year).slice(2)}`;
}

function renderChart(backtest) {
  const container = document.getElementById("chart-container");
  if (!backtest.length) {
    container.innerHTML = `<p class="muted">No backtest data yet.</p>`;
    return;
  }

  const width = 800;
  const height = 320;
  const marginLeft = 40;
  const marginBottom = 30;
  const marginTop = 10;
  const marginRight = 76;
  const plotW = width - marginLeft - marginRight;
  const plotH = height - marginTop - marginBottom;

  const groupW = plotW / backtest.length;
  const barW = groupW / 2 - 8;

  const yFor = (v) => marginTop + plotH * (1 - v);

  let bars = "";
  let labels = "";
  let gridlines = "";

  [0, 0.25, 0.5, 0.75, 1.0].forEach((v) => {
    const y = yFor(v);
    gridlines += `<line x1="${marginLeft}" y1="${y}" x2="${width - marginRight}" y2="${y}" stroke="var(--border)" stroke-width="1" />`;
    gridlines += `<text x="${marginLeft - 8}" y="${y + 4}" text-anchor="end" font-size="11" fill="var(--text-secondary)" font-family="var(--font-mono)">${Math.round(v * 100)}%</text>`;
  });

  backtest.forEach((row, i) => {
    const groupX = marginLeft + i * groupW;
    const winX = groupX + 6;
    const atsX = winX + barW + 4;

    const winY = yFor(row.win_accuracy);
    const atsY = yFor(row.ats_accuracy);

    bars += `<rect x="${winX}" y="${winY}" width="${barW}" height="${marginTop + plotH - winY}" fill="var(--accent)" rx="2">
      <title>${seasonLabel(row.season)} win accuracy: ${(row.win_accuracy * 100).toFixed(1)}%</title>
    </rect>`;
    bars += `<rect x="${atsX}" y="${atsY}" width="${barW}" height="${marginTop + plotH - atsY}" fill="var(--series-b)" rx="2">
      <title>${seasonLabel(row.season)} ATS accuracy: ${(row.ats_accuracy * 100).toFixed(1)}%</title>
    </rect>`;

    labels += `<text x="${winX + barW / 2}" y="${winY + 18}" text-anchor="middle" class="bar-value">${Math.round(row.win_accuracy * 100)}</text>`;
    labels += `<text x="${atsX + barW / 2}" y="${atsY + 18}" text-anchor="middle" class="bar-value">${Math.round(row.ats_accuracy * 100)}</text>`;
    labels += `<text x="${groupX + groupW / 2}" y="${height - 8}" text-anchor="middle" font-size="12" fill="var(--text-secondary)" font-family="var(--font-mono)">${seasonLabel(row.season)}</text>`;
  });

  const coinFlipY = yFor(0.5);

  container.innerHTML = `
    <svg viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
      ${gridlines}
      <line x1="${marginLeft}" y1="${coinFlipY}" x2="${width - marginRight}" y2="${coinFlipY}" stroke="var(--text-primary)" stroke-width="1.5" stroke-dasharray="5,4" />
      ${bars}
      <text x="${width - marginRight + 8}" y="${coinFlipY}" dy="-0.2em" class="chart-note">Coin</text>
      <text x="${width - marginRight + 8}" y="${coinFlipY}" dy="1em" class="chart-note">flip</text>
      ${labels}
    </svg>
  `;
}

async function loadPerformance() {
  const res = await fetch("data/performance.json", { cache: "no-store" });
  const data = await res.json();
  renderScorecard(data.current_season_scorecard);
  renderChart(data.backtest_by_season);
}

/* ---------- Road to the Finals ---------- */

const SVG_NS = "http://www.w3.org/2000/svg";
const RACE_TOP_N = 6;
const MS_PER_WEEK = 650;
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

const titleRace = {
  data: null,
  race: null,
  t: 0,
  playing: false,
  hasPlayed: false,
  raf: null,
  lastTs: null,
  hovered: null,
  pinned: null,
  chart: null,
  builtWidth: 0,
};

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

function ordinal(n) {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

function oddsLabel(p) {
  if (p >= 0.1) return `${Math.round(p * 100)}%`;
  return `${(p * 100).toFixed(1)}%`;
}

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// "Redmean" approximation of perceived color difference — cheap and good enough here.
function colorDistance(a, b) {
  const [r1, g1, b1] = hexToRgb(a);
  const [r2, g2, b2] = hexToRgb(b);
  const rm = (r1 + r2) / 2;
  return Math.sqrt((2 + rm / 256) * (r1 - r2) ** 2 + 4 * (g1 - g2) ** 2 + (2 + (255 - rm) / 256) * (b1 - b2) ** 2);
}

// Several teams share near-identical reds/blues (BUF and NE are the exact same red), and
// only teams on the board at the same time need to look different. Start every racer on
// its primary color, then keep swapping one team at a time to an alternate official color
// while it reduces on-screen clashes — favorites keep their primaries when it's a tie.
function assignRaceColors(racers) {
  const GOOD_ENOUGH = 150;
  const options = racers.map((team) => {
    const seen = new Set();
    const valid = (team.colors || [team.color])
      .filter((c) => /^#[0-9a-f]{6}$/i.test(c) && !seen.has(c.toLowerCase()) && seen.add(c.toLowerCase()))
      .slice(0, 3);
    return valid.length ? valid : [team.color];
  });

  const pairs = [];
  for (let a = 0; a < racers.length; a++) {
    for (let b = a + 1; b < racers.length; b++) {
      if (racers[a].member.some((m, s) => m && racers[b].member[s])) pairs.push([a, b]);
    }
  }

  const choice = racers.map(() => 0);
  const score = () => {
    let clashes = 0;
    let minDist = GOOD_ENOUGH;
    for (const [a, b] of pairs) {
      const d = colorDistance(options[a][choice[a]], options[b][choice[b]]);
      if (d < GOOD_ENOUGH) clashes++;
      minDist = Math.min(minDist, d);
    }
    const cost = choice.reduce((sum, k, rank) => sum + k * (racers.length - rank), 0);
    return [clashes, -minDist, cost];
  };
  const better = (s, t) => (s[0] !== t[0] ? s[0] < t[0] : s[1] !== t[1] ? s[1] < t[1] : s[2] < t[2]);

  let best = score();
  for (let improved = true; improved; ) {
    improved = false;
    for (let i = 0; i < racers.length; i++) {
      for (let k = 0; k < options[i].length; k++) {
        if (k === choice[i]) continue;
        const prev = choice[i];
        choice[i] = k;
        const s = score();
        if (better(s, best)) {
          best = s;
          improved = true;
        } else {
          choice[i] = prev;
        }
      }
    }
  }
  racers.forEach((team, i) => { team.color = options[i][choice[i]]; });
}

function valueAt(series, t) {
  const i = Math.floor(t);
  if (i >= series.length - 1) return series[series.length - 1];
  return series[i] + (series[i + 1] - series[i]) * (t - i);
}

// Membership is sampled finely so a team enters/leaves at the moment its line actually
// crosses into or out of the top six, not only on whole weeks.
const RACE_STEP = 0.02;
const FADE_IN = 0.2;
const FADE_OUT = 0.35;

// Two teams trading 6th place would otherwise flicker in and out of the board.
// Fill short gaps (stay on through a brief dip), then drop blink-length appearances —
// except at the very start or end, which keeps the opening and closing boards full.
const MAX_GAP_WEEKS = 0.5;
const MIN_RUN_WEEKS = 0.3;

function smoothMembership(m) {
  const n = m.length;
  const runs = (on, handle) => {
    for (let s = 0; s < n; ) {
      if (Boolean(m[s]) !== on) { s++; continue; }
      let e = s;
      while (e < n && Boolean(m[e]) === on) e++;
      handle(s, e);
      s = e;
    }
  };
  const maxGap = Math.round(MAX_GAP_WEEKS / RACE_STEP);
  const minRun = Math.round(MIN_RUN_WEEKS / RACE_STEP);
  runs(false, (s, e) => { if (s > 0 && e < n && e - s < maxGap) m.fill(1, s, e); });
  runs(true, (s, e) => { if (s > 0 && e < n && e - s < minRun) m.fill(0, s, e); });
}

function computeRace(data) {
  const last = data.checkpoints.length - 1;
  const samples = Math.round(last / RACE_STEP) + 1;
  const teams = Object.entries(data.teams).map(([abbr, team]) => ({ abbr, ...team }));
  const member = new Map(teams.map((t) => [t.abbr, new Uint8Array(samples)]));

  for (let s = 0; s < samples; s++) {
    const t = Math.min(last, s * RACE_STEP);
    const ranked = teams
      .map((team) => [team.abbr, valueAt(team.title, t)])
      .sort((a, b) => b[1] - a[1])
      .slice(0, RACE_TOP_N);
    for (const [abbr] of ranked) member.get(abbr)[s] = 1;
  }

  let maxVisible = 0.01;
  for (const team of teams) {
    const m = member.get(team.abbr);
    smoothMembership(m);
    m.forEach((on, s) => {
      if (on) maxVisible = Math.max(maxVisible, valueAt(team.title, Math.min(last, s * RACE_STEP)));
    });
  }

  const racers = teams
    .filter((team) => member.get(team.abbr).some(Boolean))
    .map((team) => {
      const m = member.get(team.abbr);
      // runStart[s]: sample where the stretch containing s began (-1 if out at s).
      // lastIn[s]: most recent sample <= s where the team was in the top six (-1 if never).
      const runStart = new Int32Array(samples);
      const lastIn = new Int32Array(samples);
      let start = -1;
      let seen = -1;
      for (let s = 0; s < samples; s++) {
        if (m[s]) {
          if (s === 0 || !m[s - 1]) start = s;
          seen = s;
          runStart[s] = start;
        } else {
          runStart[s] = -1;
        }
        lastIn[s] = seen;
      }
      return { ...team, member: m, runStart, lastIn, peak: Math.max(...team.title) };
    })
    .sort((a, b) => b.peak - a.peak);

  const current = racers
    .filter((r) => r.member[samples - 1])
    .sort((a, b) => b.title[last] - a.title[last]);
  return { racers, current, samples, maxVisible };
}

// Where a racer's line should be drawn at time t, and how opaque it is (null = hidden).
function racerSpan(racer, t, samples) {
  const s = Math.min(samples - 1, Math.max(0, Math.round(t / RACE_STEP)));
  if (racer.member[s]) {
    const start = racer.runStart[s];
    const from = start * RACE_STEP;
    const opacity = start === 0 ? 1 : Math.min(1, (t - from) / FADE_IN);
    return { from, to: t, opacity, active: true };
  }
  const last = racer.lastIn[s];
  if (last < 0) return null;
  const exitT = (last + 1) * RACE_STEP;
  const faded = (t - exitT) / FADE_OUT;
  if (faded >= 1) return null;
  return { from: racer.runStart[last] * RACE_STEP, to: exitT, opacity: Math.max(0, 1 - faded), active: false };
}

function buildRaceChart() {
  const plot = document.getElementById("title-race-plot");
  const { data, race } = titleRace;
  const width = Math.max(300, plot.clientWidth);
  const height = Math.round(Math.min(380, Math.max(250, width * 0.46)));
  const narrow = width < 520;
  const m = { left: 40, right: narrow ? 74 : 92, top: 18, bottom: 28 };
  const plotW = width - m.left - m.right;
  const plotH = height - m.top - m.bottom;
  const n = data.checkpoints.length;

  // Fixed scale for the whole animation, so movement is real movement, not rescaling.
  const step = [0.02, 0.05, 0.1, 0.2, 0.25].find((s) => race.maxVisible / s <= 5) || 0.25;
  const yMax = Math.ceil(race.maxVisible / step) * step;
  // Linear in t, so fractional weeks land between checkpoints.
  const x = (t) => m.left + (n === 1 ? plotW / 2 : (t * plotW) / (n - 1));
  const y = (v) => m.top + plotH * (1 - v / yMax);

  const svg = svgEl("svg", { viewBox: `0 0 ${width} ${height}`, role: "img",
    "aria-label": `Title odds race. Current top six: ${race.current.map((t) => t.abbr).join(", ")}` });

  for (let v = 0; v <= yMax + 1e-9; v += step) {
    svg.appendChild(svgEl("line", { x1: m.left, x2: width - m.right + 8, y1: y(v), y2: y(v), stroke: "var(--border)" }));
    const label = svgEl("text", { x: m.left - 8, y: y(v) + 4, "text-anchor": "end", class: "chart-axis" });
    label.textContent = `${Math.round(v * 100)}%`;
    svg.appendChild(label);
  }

  // Weekly dots while they fit; once a long season crowds them, one per month plus "Now".
  const weekly = n === 1 || plotW / (n - 1) >= 40;
  const month = (i) => data.checkpoints[i]?.slice(0, 3);
  const isKey = (i) => weekly || month(i) !== month(i - 1);
  let lastLabelX = -Infinity;
  data.checkpoints.forEach((cp, i) => {
    const crowded = i < n - 1 && (x(i) - lastLabelX < 32 || x(n - 1) - x(i) < 32);
    if (!isKey(i) || crowded) return;
    lastLabelX = x(i);
    const label = svgEl("text", { x: x(i), y: height - 8, "text-anchor": "middle", class: "chart-axis" });
    label.textContent = weekly ? cp : month(i);
    svg.appendChild(label);
  });

  const markerR = narrow ? 12 : 15;
  // Lowest peak drawn first, so the strongest contenders sit on top where lines cross.
  const teams = [...race.racers].reverse().map((team) => {
    // Outer group: hover/pin dimming (CSS). Inner group: enter/exit fade (inline opacity).
    const group = svgEl("g", { class: "title-race-team", "data-team": team.abbr });
    const fade = svgEl("g");
    const line = svgEl("polyline", { fill: "none", stroke: team.color, "stroke-width": 2.5,
      "stroke-linejoin": "round", "stroke-linecap": "round" });
    const dots = team.title.map((v, i) => {
      const dot = svgEl("circle", { cx: x(i), cy: y(v), r: 3, fill: isKey(i) ? team.color : "transparent" }); // still hoverable
      const title = svgEl("title");
      title.textContent = `${team.abbr} · ${data.checkpoints[i]}: ${oddsLabel(v)} to win the title`;
      dot.appendChild(title);
      return dot;
    });
    const leader = svgEl("line", { stroke: team.color, "stroke-width": 1.5, opacity: 0.55 });
    const ring = svgEl("circle", { r: markerR, fill: "var(--bg-surface)", stroke: team.color, "stroke-width": 2 });
    const logo = svgEl("image", { href: logoPath(team.abbr), width: markerR * 1.5, height: markerR * 1.5 });
    const value = svgEl("text", { class: "title-race-value" });
    fade.append(line, ...dots, leader, ring, logo, value);
    group.appendChild(fade);
    group.addEventListener("mouseenter", () => setRaceHover(team.abbr));
    group.addEventListener("mouseleave", () => setRaceHover(null));
    svg.appendChild(group);
    return { team, group, fade, line, dots, leader, ring, logo, value };
  });

  plot.replaceChildren(svg);
  titleRace.chart = { svg, teams, x, y, n, markerR, top: m.top, bottom: height - m.bottom };
  titleRace.builtWidth = plot.clientWidth;
  updateRace(titleRace.t);
  applyRaceFocus();
}

function updateRace(t) {
  const { teams, x, y, markerR, top, bottom } = titleRace.chart;
  const { samples } = titleRace.race;

  const shown = [];
  for (const entry of teams) {
    const span = racerSpan(entry.team, t, samples);
    if (!span) {
      entry.group.style.display = "none";
      continue;
    }
    entry.group.style.display = "";
    entry.fade.style.opacity = span.opacity;

    const series = entry.team.title;
    const points = [`${x(span.from)},${y(valueAt(series, span.from))}`];
    for (let i = Math.floor(span.from) + 1; i < span.to; i++) points.push(`${x(i)},${y(series[i])}`);
    points.push(`${x(span.to)},${y(valueAt(series, span.to))}`);
    entry.line.setAttribute("points", points.join(" "));
    entry.dots.forEach((dot, i) => {
      dot.style.display = i >= span.from - 1e-6 && i <= span.to + 1e-6 ? "" : "none";
    });

    // A team that just dropped out loses its logo at once — only its line fades away —
    // so it never sits on top of the contenders still in the race.
    for (const el of [entry.leader, entry.ring, entry.logo, entry.value]) {
      el.style.display = span.active ? "" : "none";
    }
    if (!span.active) continue;

    const v = valueAt(series, span.to);
    shown.push({ entry, v, tipX: x(span.to), tipY: y(v), labelY: y(v) });
  }

  // Keep the contenders' logos from stacking on each other when their odds are close.
  const gap = markerR * 2 + 4;
  const ordered = [...shown].sort((a, b) => a.tipY - b.tipY);
  ordered.forEach((tip, i) => {
    tip.labelY = Math.max(tip.tipY, i === 0 ? top + markerR : ordered[i - 1].labelY + gap);
  });
  for (let i = ordered.length - 1; i >= 0; i--) {
    const limit = i === ordered.length - 1 ? bottom - markerR : ordered[i + 1].labelY - gap;
    ordered[i].labelY = Math.min(ordered[i].labelY, limit);
  }

  for (const { entry, v, tipX, tipY, labelY } of shown) {
    const markerX = tipX + markerR + 8;
    entry.leader.setAttribute("x1", tipX);
    entry.leader.setAttribute("y1", tipY);
    entry.leader.setAttribute("x2", markerX - markerR);
    entry.leader.setAttribute("y2", labelY);
    entry.ring.setAttribute("cx", markerX);
    entry.ring.setAttribute("cy", labelY);
    entry.logo.setAttribute("x", markerX - markerR * 0.75);
    entry.logo.setAttribute("y", labelY - markerR * 0.75);
    entry.value.setAttribute("x", markerX + markerR + 5);
    entry.value.setAttribute("y", labelY + 4);
    entry.value.textContent = oddsLabel(v);
  }

  const { checkpoints } = titleRace.data;
  const label = checkpoints[Math.min(checkpoints.length - 1, Math.round(t))];
  document.getElementById("title-race-week").textContent = label;
  const scrub = document.getElementById("title-race-scrub");
  scrub.value = t;
  scrub.setAttribute("aria-valuetext", label);
}

function setPlayLabel() {
  const btn = document.getElementById("title-race-play");
  const atEnd = titleRace.t >= titleRace.chart.n - 1 - 1e-6;
  btn.textContent = titleRace.playing ? "Pause" : atEnd && titleRace.hasPlayed ? "Replay" : "Play";
}

function playRace() {
  const last = titleRace.chart.n - 1;
  if (last === 0) return;
  if (titleRace.t >= last - 1e-6) titleRace.t = 0;
  titleRace.playing = true;
  titleRace.hasPlayed = true;
  titleRace.lastTs = null;
  setPlayLabel();

  const tick = (ts) => {
    if (!titleRace.playing) return;
    if (titleRace.lastTs === null) {
      titleRace.lastTs = ts;
    } else if (reduceMotion.matches) {
      // Reduced motion: jump a whole week at a time instead of gliding.
      if (ts - titleRace.lastTs >= MS_PER_WEEK) {
        titleRace.t = Math.min(last, Math.floor(titleRace.t) + 1);
        titleRace.lastTs = ts;
      }
    } else {
      titleRace.t = Math.min(last, titleRace.t + (ts - titleRace.lastTs) / MS_PER_WEEK);
      titleRace.lastTs = ts;
    }
    updateRace(titleRace.t);
    if (titleRace.t >= last) {
      pauseRace();
      return;
    }
    titleRace.raf = requestAnimationFrame(tick);
  };
  updateRace(titleRace.t);
  titleRace.raf = requestAnimationFrame(tick);
}

function pauseRace() {
  titleRace.playing = false;
  cancelAnimationFrame(titleRace.raf);
  setPlayLabel();
}

function setRaceHover(abbr) {
  titleRace.hovered = abbr;
  applyRaceFocus();
}

function applyRaceFocus() {
  const active = titleRace.hovered || titleRace.pinned;
  const plot = document.getElementById("title-race-plot");
  plot.classList.toggle("has-focus", Boolean(active));
  for (const entry of titleRace.chart.teams) {
    const on = entry.team.abbr === active;
    entry.group.classList.toggle("is-focused", on);
    if (on) entry.group.parentNode.appendChild(entry.group);
  }
  document.querySelectorAll(".title-race-row").forEach((row) => {
    row.classList.toggle("is-focused", row.dataset.team === active);
    row.setAttribute("aria-pressed", String(row.dataset.team === titleRace.pinned));
  });
}

function renderRaceLegend() {
  const { data } = titleRace;
  const top = titleRace.race.current;
  const last = data.checkpoints.length - 1;
  const legend = document.getElementById("title-race-legend");
  legend.replaceChildren();

  for (const team of top) {
    const now = team.title[last];
    const row = document.createElement("button");
    row.type = "button";
    row.className = "title-race-row";
    row.dataset.team = team.abbr;
    row.style.setProperty("--team", team.color);

    let delta = "";
    let deltaText = "";
    if (last > 0) {
      const d = (now - team.title[last - 1]) * 100;
      const cls = d >= 0.05 ? "is-up" : d <= -0.05 ? "is-down" : "";
      const arrow = d >= 0.05 ? "▲" : d <= -0.05 ? "▼" : "–";
      delta = `<span class="row-delta ${cls}">${arrow} ${Math.abs(d).toFixed(1)}</span> since ${data.checkpoints[last - 1]}`;
      deltaText = `${d >= 0 ? "up" : "down"} ${Math.abs(d).toFixed(1)} points since ${data.checkpoints[last - 1]}`;
    }
    const sos = team.sos_remaining_rank ? `${ordinal(team.sos_remaining_rank)}-hardest schedule left` : "Schedule complete";

    row.setAttribute("aria-label",
      `${team.name}, ${team.record}: ${oddsLabel(now)} to win the title${deltaText ? `, ${deltaText}` : ""}. ` +
      `Playoff odds ${oddsLabel(team.playoff[last])}. Toggle to highlight on the chart.`);
    row.innerHTML = `
      <img class="row-logo" src="${logoPath(team.abbr)}" alt="" onerror="this.style.visibility='hidden'">
      <span class="row-main">
        <span class="row-top">
          <span class="row-abbr">${team.abbr}</span>
          <span class="row-record">${team.record}</span>
          <span class="row-odds">${oddsLabel(now)}</span>
        </span>
        <span class="row-sub">${delta}</span>
        <span class="row-sub">Playoffs ${oddsLabel(team.playoff[last])} · ${team.proj_wins.toFixed(1)} proj W · ${sos}</span>
      </span>
    `;
    row.addEventListener("mouseenter", () => setRaceHover(team.abbr));
    row.addEventListener("mouseleave", () => setRaceHover(null));
    row.addEventListener("click", () => {
      titleRace.pinned = titleRace.pinned === team.abbr ? null : team.abbr;
      applyRaceFocus();
    });
    legend.appendChild(row);
  }
}

async function loadRace() {
  const res = await fetch("data/race.json", { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const last = data.checkpoints.length - 1;

  titleRace.data = data;
  titleRace.race = computeRace(data);
  assignRaceColors(titleRace.race.racers);
  titleRace.t = last;

  document.getElementById("title-race").hidden = false;
  document.getElementById("title-race-sims").textContent = data.n_sims.toLocaleString();
  document.getElementById("title-race-meta").textContent =
    `${data.n_sims.toLocaleString()} sims · ${data.checkpoints[last]}`;

  const scrub = document.getElementById("title-race-scrub");
  scrub.max = last;
  scrub.disabled = last === 0;
  scrub.addEventListener("input", () => {
    if (titleRace.playing) pauseRace();
    titleRace.t = Number(scrub.value);
    updateRace(titleRace.t);
    setPlayLabel();
  });
  // Dragging is smooth (step 0.01), but the keyboard jumps a whole week per press.
  scrub.addEventListener("keydown", (e) => {
    const moves = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -1, PageUp: 1 };
    let target;
    if (e.key in moves) {
      target = moves[e.key] < 0 ? Math.ceil(titleRace.t - 1e-6) - 1 : Math.floor(titleRace.t + 1e-6) + 1;
    } else if (e.key === "Home") {
      target = 0;
    } else if (e.key === "End") {
      target = last;
    } else {
      return;
    }
    e.preventDefault();
    if (titleRace.playing) pauseRace();
    titleRace.t = Math.max(0, Math.min(last, target));
    updateRace(titleRace.t);
    setPlayLabel();
  });
  scrub.setAttribute("aria-valuetext", data.checkpoints[last]);

  const playBtn = document.getElementById("title-race-play");
  playBtn.disabled = last === 0;
  playBtn.addEventListener("click", () => (titleRace.playing ? pauseRace() : playRace()));

  renderRaceLegend();
  buildRaceChart();
  setPlayLabel();

  new ResizeObserver(() => {
    const plot = document.getElementById("title-race-plot");
    if (Math.abs(plot.clientWidth - titleRace.builtWidth) > 4) buildRaceChart();
  }).observe(document.getElementById("title-race-plot"));
}

loadRace().catch((err) => console.error(err));

initConsole().catch((err) => {
  console.error(err);
  document.getElementById("console-status").textContent = "Couldn't load the season manifest.";
});

loadPerformance().catch((err) => console.error(err));
