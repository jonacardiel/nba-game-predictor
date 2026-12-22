const LOGO_DIR = "assets/logos";

let teamsMeta = {};
let odds = {};

function logoPath(team) {
  return `${LOGO_DIR}/${team}.png`;
}

function pct(p) {
  if (p === null || p === undefined || p <= 0) return "—";
  if (p < 0.005) return "<1%";
  if (p > 0.995) return ">99%";
  return `${Math.round(p * 100)}%`;
}

function heat(p) {
  return `background: rgba(255, 154, 60, ${(Math.min(1, p) * 0.28).toFixed(3)})`;
}

function teamRow(team, seed, prob, { isOut = false } = {}) {
  const color = teamsMeta[team]?.color || "transparent";
  const seedOdds = seed ? odds[team]?.seed_probs?.[seed - 1] : null;
  const title = seedOdds != null ? `${teamsMeta[team]?.name}: ${pct(seedOdds)} chance of being the ${seed} seed` : "";
  const probHtml = `<span class="bk-prob ${isOut ? "" : prob >= 0.6 ? "value-lime" : "value-cyan"}">${Math.round(prob * 100)}%</span>`;
  return `
    <div class="bk-team${isOut ? " is-out" : ""}" style="--team:${color}" title="${title}">
      <span class="bk-seed">${seed ?? ""}</span>
      <img class="bk-logo" src="${logoPath(team)}" alt="" onerror="this.style.visibility='hidden'">
      <span class="bk-name"><span class="bk-abbr">${team}</span>
      <span class="bk-rec">${odds[team]?.record ?? ""}</span></span>
      ${probHtml}
    </div>`;
}

function gameCard(game) {
  const label = `${game.home} vs ${game.away}: ${game.home} ${Math.round(game.p_home * 100)}%, ` +
    `${game.away} ${Math.round((1 - game.p_home) * 100)}%. Projected winner ${game.winner}.`;
  return `
    <div class="bk-game" role="group" aria-label="${label}">
      ${teamRow(game.home, game.home_seed, game.p_home, { isOut: game.winner !== game.home })}
      ${teamRow(game.away, game.away_seed, 1 - game.p_home, { isOut: game.winner !== game.away })}
    </div>`;
}

function round(title, gamesHtml) {
  return `
    <div class="bk-round">
      <div class="bk-round-title">${title}</div>
      <div class="bk-round-games">${gamesHtml}</div>
    </div>`;
}

function confBlock(conf, data) {
  const c = data.conferences[conf];
  const titles = ["First Round", "Conf. Semifinals", "Conf. Finals"];
  return `
    <div class="conf-block is-${conf.toLowerCase()}">
      <h3>${conf.toUpperCase()}</h3>
      <div class="conf-bracket">
        ${c.rounds.map((games, i) => round(titles[i], games.map(gameCard).join(""))).join("")}
      </div>
      <div class="play-in">
        ${round("Play-In Tournament", c.play_in.map(({ name, game }) =>
          `<div><div class="bk-round-title">${name}</div>${gameCard(game)}</div>`).join(""))}
      </div>
    </div>`;
}

function finalsBlock(data) {
  const f = data.finals;
  const seedOf = (conf, team) => data.conferences[conf].seeds.find((s) => s.team === team)?.seed;
  const champ = f.winner;
  const label = `NBA Finals: ${f.east} ${Math.round(f.p_east * 100)}%, ${f.west} ${Math.round((1 - f.p_east) * 100)}%.`;
  return `
    <div class="finals-block">
      <h3>NBA FINALS</h3>
      <div class="bk-game" role="group" aria-label="${label}">
        ${teamRow(f.east, seedOf("East", f.east), f.p_east, { isOut: champ !== f.east })}
        ${teamRow(f.west, seedOf("West", f.west), 1 - f.p_east, { isOut: champ !== f.west })}
      </div>
      <div class="finals-champ" style="--team:${teamsMeta[champ]?.color || "var(--accent)"}">
        <img src="${logoPath(champ)}" alt="">
        <span class="finals-champ-name">${teamsMeta[champ]?.name ?? champ}</span>
        <span class="finals-champ-odds">Projected champion &middot; ${pct(odds[champ].title)} to actually win it</span>
      </div>
    </div>`;
}

function renderIntro(data) {
  const asOf = new Date(data.generated).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  document.getElementById("bracket-meta").textContent = `${data.n_sims.toLocaleString()} sims · as of ${asOf}`;
  document.getElementById("bracket-intro").innerHTML =
    `One likely path: teams are seeded by projected wins, seeds 7–10 go through the play-in, and the model's favorite ` +
    `advances every time. Percentages are the chance of winning that best-of-7 series (or the single game, in the play-in). ` +
    `The exact bracket is very unlikely to happen, which is why the <a href="#odds-section">odds table</a> below is the real answer.`;
}

function oddsTable(conf, data) {
  const seeded = data.conferences[conf].seeds.map((s) => s.team);
  const rest = Object.entries(odds)
    .filter(([team, o]) => o.conf === conf && !seeded.includes(team))
    .sort((a, b) => b[1].playoff - a[1].playoff)
    .map(([team]) => team);
  const order = [...seeded, ...rest];

  const cols = [
    ["playoff", "Playoffs"],
    ["semis", "Semis"],
    ["conf_finals", "Conf Fin"],
    ["conf_title", "Finals"],
    ["title", "Title"],
  ];

  const rows = order.map((team, i) => {
    const o = odds[team];
    const seed = i < seeded.length ? i + 1 : null;
    const seedCell = `<td${seed ? "" : ' class="muted-cell"'}>${seed ?? "—"}</td>`;
    return `
      <tr${i === seeded.length - 1 ? ' class="is-cutline"' : ""}>
        <td class="team-col">
          <span class="team-cell">
            <img src="${logoPath(team)}" alt="" onerror="this.style.visibility='hidden'">${team}
          </span>
        </td>
        <td>${o.record}</td>
        <td>${o.proj_wins.toFixed(1)}</td>
        ${seedCell}
        ${cols.map(([key]) => `<td style="${heat(o[key])}">${pct(o[key])}</td>`).join("")}
      </tr>`;
  });

  return `
    <div>
      <h3>${conf.toUpperCase()}</h3>
      <div class="table-scroll">
        <table class="odds-table">
          <thead>
            <tr>
              <th class="team-col" scope="col">Team</th>
              <th scope="col">Rec</th>
              <th scope="col" title="Projected wins, averaged across all simulations">Proj W</th>
              <th scope="col">Seed</th>
              ${cols.map(([, label]) => `<th scope="col">${label}</th>`).join("")}
            </tr>
          </thead>
          <tbody>${rows.join("")}</tbody>
        </table>
      </div>
    </div>`;
}

async function loadBracket() {
  const res = await fetch("data/bracket.json", { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  teamsMeta = data.teams;
  odds = data.odds;

  renderIntro(data);
  document.getElementById("bracket").innerHTML =
    confBlock("East", data) + finalsBlock(data) + confBlock("West", data);
  document.getElementById("odds-grid").innerHTML = oddsTable("East", data) + oddsTable("West", data);
}

loadBracket().catch((err) => {
  console.error(err);
  document.getElementById("bracket-intro").textContent =
    "Couldn't load the playoff simulation — it's generated by the daily update and may not exist yet.";
});
