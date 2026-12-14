/**
 * Skills' elements: <skills-page> (the Skills page: Catalogue, Crew roles and
 * Usage, and a sheet for one skill) and <skills-task> (a task's Skills tab:
 * which of its agents used which skills, and when, step by step). Wheelhouse
 * sets `host`, `entry` and `data` (the provider's value).
 *
 * The page changes one thing: which skills each crew role is given, kept in
 * this plugin's own settings and saved with `host.saveSettings` on the
 * captain's click. It shows the change at once and keeps it until the
 * provider's next answer has it.
 *
 * Every value from a skill or a transcript (names, descriptions, paths, task
 * titles) is set as text, never as HTML.
 */

const STYLE = `
:host { display: block; color: var(--foreground); font-family: var(--font-sans, inherit); font-size: 0.9rem; container-type: inline-size; --src-firstmate: var(--sea); --src-wheelhouse: var(--gold, var(--brass)); --src-yours: var(--teal, var(--sea)); --src-project: var(--working, var(--sea)); --src-plugin: var(--brass, var(--gold)); }
* { box-sizing: border-box; }
a { color: var(--sea); text-decoration: none; }
a:hover { text-decoration: underline; }
button { font: inherit; color: inherit; }
button:focus-visible, input:focus-visible, select:focus-visible, a:focus-visible, [tabindex]:focus-visible { outline: 2px solid var(--ring, var(--sea)); outline-offset: 2px; }
h1 { font-family: var(--font-title, var(--font-display, inherit)); font-weight: 400; font-size: 1.6rem; line-height: 1.2; margin: 0; }
h2 { font-family: var(--font-mono, ui-monospace, monospace); font-weight: 500; font-size: 1.1rem; margin: 0; overflow-wrap: anywhere; }
p { margin: 0.25rem 0; }
.muted { color: var(--muted-foreground); }
.xs { font-size: 0.78rem; }
.small { font-size: 0.85rem; }
.mono { font-family: var(--font-mono, ui-monospace, monospace); }
.num { font-variant-numeric: tabular-nums; }
.grow { flex: 1; min-width: 0; }
.row { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 0.75rem; }
.lede { margin: 0.35rem 0 0; max-width: 68ch; color: var(--muted-foreground); }
.tabs { display: flex; gap: 0.25rem; overflow-x: auto; scrollbar-width: none; border-bottom: 1px solid var(--hair, var(--border)); margin-bottom: 1.25rem; }
.tab { border: 0; border-bottom: 2px solid transparent; background: none; padding: 0.45rem 0.7rem; margin-bottom: -1px; font-size: 1.05rem; font-weight: 600; letter-spacing: 0.1em; font-variant-caps: all-small-caps; color: var(--muted-foreground); cursor: pointer; white-space: nowrap; }
.tab:hover { color: var(--foreground); }
.tab[aria-selected='true'] { border-color: var(--brass, var(--gold)); color: var(--foreground); }
.label { display: flex; align-items: center; gap: 0.75rem; font: 500 0.66rem var(--font-mono, monospace); letter-spacing: 0.24em; text-transform: uppercase; color: var(--muted-foreground); margin: 1.75rem 0 0.7rem; }
.label::after { content: ''; flex: 1; min-width: 1rem; border-top: 1px solid var(--hair, var(--border)); }
.stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); border: 1px solid var(--hair, var(--border)); border-radius: var(--radius, 10px); margin-top: 1.25rem; }
.stat { padding: 0.85rem 1rem; min-width: 0; }
.stat + .stat { border-left: 1px solid var(--hair, var(--border)); }
.stat .k { font: 500 0.6rem var(--font-mono, monospace); letter-spacing: 0.22em; text-transform: uppercase; color: var(--muted-foreground); }
.stat .n { font-size: 1.5rem; font-weight: 600; line-height: 1.25; font-variant-numeric: tabular-nums; }
.stat .d { font-size: 0.8rem; color: var(--muted-foreground); }
.filters { display: flex; flex-wrap: wrap; gap: 0.6rem; align-items: center; margin-top: 1.25rem; }
.search { flex: 1 1 16rem; min-width: 0; }
input[type=search], select { font: inherit; font-size: 0.88rem; padding: 0.35rem 0.6rem; border-radius: 6px; border: 1px solid var(--input, var(--border)); background: var(--background); color: var(--foreground); }
input[type=search] { width: 100%; }
.chips { display: flex; flex-wrap: wrap; gap: 0.35rem; }
.chip { display: inline-flex; align-items: center; gap: 0.35rem; border: 1px solid var(--border); border-radius: 999px; padding: 0.12rem 0.65rem; font-size: 0.82rem; background: transparent; cursor: pointer; color: var(--muted-foreground); white-space: nowrap; }
.chip[aria-pressed='true'] { color: var(--foreground); border-color: color-mix(in srgb, var(--sea) 55%, transparent); background: color-mix(in srgb, var(--sea) 9%, transparent); }
.chip .c { font: 0.7rem var(--font-mono, monospace); opacity: 0.8; }
.src { display: inline-flex; align-items: center; font: 500 0.58rem var(--font-mono, monospace); letter-spacing: 0.16em; text-transform: uppercase; padding: 0.05rem 0.4rem; border-radius: 4px; border: 1px solid; white-space: nowrap; }
.src[data-s='firstmate'] { color: var(--src-firstmate); border-color: color-mix(in srgb, var(--src-firstmate) 45%, transparent); }
.src[data-s='wheelhouse'] { color: var(--src-wheelhouse); border-color: color-mix(in srgb, var(--src-wheelhouse) 45%, transparent); }
.src[data-s='yours'] { color: var(--src-yours); border-color: color-mix(in srgb, var(--src-yours) 45%, transparent); }
.src[data-s='project'] { color: var(--src-project); border-color: color-mix(in srgb, var(--src-project) 45%, transparent); }
.src[data-s='plugin'] { color: var(--src-plugin); border-color: color-mix(in srgb, var(--src-plugin) 45%, transparent); }
.flag { font: 500 0.56rem var(--font-mono, monospace); letter-spacing: 0.14em; text-transform: uppercase; padding: 0.02rem 0.35rem; border-radius: 4px; white-space: nowrap; color: var(--muted-foreground); border: 1px solid var(--border); }
.flag.gold { color: var(--brass, var(--gold)); border-color: color-mix(in srgb, var(--brass, var(--gold)) 45%, transparent); }
.flag.sea { color: var(--sea); border-color: color-mix(in srgb, var(--sea) 45%, transparent); }
.harn { display: inline-flex; gap: 0.2rem; }
.h { font: 600 0.6rem var(--font-mono, monospace); width: 1.55rem; text-align: center; padding: 0.05rem 0; border-radius: 4px; border: 1px solid var(--hair, var(--border)); color: var(--muted-foreground); opacity: 0.35; }
.h.on { opacity: 1; color: var(--foreground); background: var(--muted); }
.list { border: 1px solid var(--hair, var(--border)); border-radius: var(--radius, 10px); margin-top: 1rem; overflow: hidden; }
.list-head, .sk { display: grid; grid-template-columns: minmax(0, 1fr) 7rem 6rem 5rem 3rem; gap: 1rem; align-items: center; padding: 0.75rem 1rem; }
.list-head { font: 500 0.58rem var(--font-mono, monospace); letter-spacing: 0.2em; text-transform: uppercase; color: var(--muted-foreground); padding-top: 0.5rem; padding-bottom: 0.5rem; border-bottom: 1px solid var(--hair, var(--border)); }
.sk + .sk { border-top: 1px solid var(--hair, var(--border)); }
.sk { cursor: pointer; }
.sk:hover { background: color-mix(in srgb, var(--muted) 45%, transparent); }
.sk.is-off .name, .sk.is-off .desc { opacity: 0.55; }
.name { font-family: var(--font-mono, monospace); font-size: 0.9rem; font-weight: 500; overflow-wrap: anywhere; }
.name.title { display: block; font-size: 1.1rem; margin-bottom: 0.4rem; }
.name .ns { color: var(--muted-foreground); font-weight: 400; }
.desc { font-size: 0.85rem; color: var(--muted-foreground); margin-top: 0.15rem; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.meta { display: flex; gap: 0.4rem; align-items: center; flex-wrap: wrap; margin-top: 0.35rem; }
.use { text-align: right; font-size: 0.85rem; font-variant-numeric: tabular-nums; }
.use .last { display: block; font-size: 0.72rem; color: var(--muted-foreground); }
.group { padding: 0.45rem 1rem; background: color-mix(in srgb, var(--muted) 50%, transparent); display: flex; gap: 0.6rem; align-items: center; border-top: 1px solid var(--hair, var(--border)); font-size: 0.8rem; color: var(--muted-foreground); }
.group:first-of-type { border-top: 0; }
.group .gl { flex: 1; }
.spark { width: 88px; height: 22px; display: block; }
.spark path { fill: none; stroke: var(--sea); stroke-width: 1.4; }
.spark path.fill { fill: color-mix(in srgb, var(--sea) 14%, transparent); stroke: none; }
.switch { position: relative; width: 2.5rem; height: 1.45rem; border-radius: 999px; border: 1px solid var(--input, var(--border)); background: var(--muted); cursor: pointer; padding: 0; flex-shrink: 0; }
.switch::after { content: ''; position: absolute; top: 0.15rem; left: 0.15rem; width: 1.05rem; height: 1.05rem; border-radius: 999px; background: var(--muted-foreground); transition: transform 140ms ease; }
.switch[aria-checked='true'] { background: var(--brass, var(--gold)); border-color: var(--brass, var(--gold)); }
.switch[aria-checked='true']::after { transform: translateX(1.05rem); background: var(--background); }
.switch:disabled { opacity: 0.5; cursor: not-allowed; }
.switch.sm { width: 2.05rem; height: 1.2rem; }
.switch.sm::after { width: 0.8rem; height: 0.8rem; }
.switch.sm[aria-checked='true']::after { transform: translateX(0.85rem); }
.note { border: 1px solid var(--hair, var(--border)); background: color-mix(in srgb, var(--muted) 45%, transparent); border-radius: var(--radius, 10px); padding: 0.75rem 1rem; font-size: 0.88rem; margin-top: 1rem; }
.note b { font-weight: 600; }
.status { min-height: 1.2rem; font-size: 0.82rem; margin-top: 0.5rem; }
.error { color: var(--danger, #b42318); }
.ok { color: var(--success, #1b7a43); }
.role-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(13rem, 1fr)); gap: 0.75rem; margin-top: 1rem; }
.role-card { border: 1px solid var(--hair, var(--border)); border-radius: var(--radius, 10px); padding: 0.8rem 1rem; }
.role-card .rk { display: flex; justify-content: space-between; align-items: baseline; gap: 0.5rem; }
.role-card b { font-weight: 600; }
.matrix-wrap { overflow-x: auto; border: 1px solid var(--hair, var(--border)); border-radius: var(--radius, 10px); margin-top: 1rem; }
table { width: 100%; border-collapse: collapse; }
.matrix th, .matrix td { padding: 0.45rem 0.6rem; border-bottom: 1px solid var(--hair, var(--border)); text-align: center; white-space: nowrap; }
.matrix th:first-child, .matrix td:first-child { text-align: left; position: sticky; left: 0; background: var(--card, var(--background)); z-index: 1; }
.matrix thead th { font-weight: 500; vertical-align: bottom; font-size: 0.85rem; }
.matrix thead th .rh { display: block; font: 0.66rem var(--font-mono, monospace); color: var(--muted-foreground); font-weight: 400; }
.matrix td.sn { font-family: var(--font-mono, monospace); font-size: 0.82rem; }
.matrix tr.grp td { background: color-mix(in srgb, var(--muted) 55%, var(--card, var(--background))); font-size: 0.78rem; color: var(--muted-foreground); text-align: left; }
.cell { width: 1.55rem; height: 1.55rem; border-radius: 0.35rem; border: 1px solid var(--border); background: transparent; cursor: pointer; display: inline-grid; place-items: center; padding: 0; color: var(--muted-foreground); }
.cell[data-v='on'] { background: color-mix(in srgb, var(--sea) 16%, transparent); border-color: color-mix(in srgb, var(--sea) 60%, transparent); color: var(--sea); }
.cell[data-v='off'] { border-style: dashed; opacity: 0.6; cursor: not-allowed; }
.cell svg { width: 0.85rem; height: 0.85rem; }
.legend { display: flex; gap: 1rem; flex-wrap: wrap; font-size: 0.82rem; color: var(--muted-foreground); margin-top: 0.7rem; align-items: center; }
.legend span { display: inline-flex; gap: 0.4rem; align-items: center; }
.legend .cell { width: 1.05rem; height: 1.05rem; cursor: default; }
.role-pick { display: none; }
.mini th { text-align: left; font: 500 0.58rem var(--font-mono, monospace); letter-spacing: 0.2em; text-transform: uppercase; color: var(--muted-foreground); padding: 0.4rem 0.5rem; border-bottom: 1px solid var(--hair, var(--border)); }
.mini td { padding: 0.5rem; border-bottom: 1px solid var(--hair, var(--border)); vertical-align: top; }
.mini td.r, .mini th.r { text-align: right; font-variant-numeric: tabular-nums; }
.meter { display: inline-block; width: 3.5rem; height: 0.4rem; border-radius: 999px; background: var(--muted); overflow: hidden; vertical-align: middle; margin-left: 0.35rem; }
.meter i { display: block; height: 100%; background: var(--sea); }
.two { display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr); gap: 2rem; }
.bars { display: flex; flex-direction: column; gap: 0.45rem; }
.bar-row { display: grid; grid-template-columns: minmax(6rem, 13rem) minmax(0, 1fr) 2.5rem; gap: 0.75rem; align-items: center; cursor: pointer; border: 0; background: none; padding: 0; text-align: left; }
.bar-row .bn { font-family: var(--font-mono, monospace); font-size: 0.8rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.track-bar { height: 0.65rem; border-radius: 3px; background: color-mix(in srgb, var(--muted) 80%, transparent); overflow: hidden; display: flex; }
.track-bar i { display: block; height: 100%; background: var(--sea); }
.track-bar i.inf { background: color-mix(in srgb, var(--sea) 40%, transparent); }
.swatch { display: inline-block; width: 0.9rem; height: 0.55rem; border-radius: 2px; background: var(--sea); }
.swatch.inf { background: color-mix(in srgb, var(--sea) 40%, transparent); }
.bar-row .bv { text-align: right; font-variant-numeric: tabular-nums; color: var(--muted-foreground); font-size: 0.82rem; }
.btn { border: 1px solid var(--border); background: transparent; border-radius: 999px; padding: 0.15rem 0.7rem; font-size: 0.8rem; cursor: pointer; white-space: nowrap; }
.btn:hover { background: var(--accent, var(--muted)); }
.btn:disabled { opacity: 0.55; cursor: default; }
.scrim { position: fixed; inset: 0; background: color-mix(in srgb, #000 35%, transparent); z-index: 80; }
.sheet { position: fixed; top: 3.75rem; right: 0; bottom: 0; width: min(34rem, 100%); background: var(--card, var(--background)); color: var(--card-foreground, var(--foreground)); border-left: 1px solid var(--hair, var(--border)); z-index: 81; overflow-y: auto; padding: 1.4rem 1.6rem 3rem; box-shadow: -20px 0 60px rgb(0 0 0 / 0.25); }
.sheet-head { display: flex; align-items: flex-start; gap: 0.75rem; }
.close { border: 1px solid var(--border); background: transparent; border-radius: 999px; width: 2rem; height: 2rem; cursor: pointer; display: grid; place-items: center; flex: none; }
.toggles > div { display: flex; align-items: center; gap: 0.75rem; padding: 0.5rem 0; border-bottom: 1px solid var(--hair, var(--border)); }
.toggles small { display: block; color: var(--muted-foreground); font-size: 0.76rem; }
dl.kv { display: grid; grid-template-columns: 7rem minmax(0, 1fr); gap: 0.35rem 0.75rem; margin: 0; font-size: 0.85rem; }
dl.kv dt { color: var(--muted-foreground); }
dl.kv dd { margin: 0; font-family: var(--font-mono, monospace); font-size: 0.78rem; overflow-wrap: anywhere; }
pre.md { white-space: pre-wrap; font: 0.78rem/1.5 var(--font-mono, monospace); background: color-mix(in srgb, var(--muted) 55%, transparent); border-radius: 8px; padding: 0.75rem 0.9rem; margin: 0.5rem 0 0; overflow-wrap: anywhere; }
details summary { cursor: pointer; color: var(--muted-foreground); font-size: 0.85rem; }
.avail { display: flex; flex-wrap: wrap; gap: 0.35rem; }
.avail .a { font: 0.74rem var(--font-mono, monospace); padding: 0.1rem 0.45rem; border-radius: 4px; border: 1px solid var(--hair, var(--border)); color: var(--muted-foreground); }
.avail .a.u { color: var(--brass, var(--gold)); border-color: color-mix(in srgb, var(--brass, var(--gold)) 50%, transparent); background: color-mix(in srgb, var(--brass, var(--gold)) 7%, transparent); }
.avail a.a:hover { text-decoration: none; color: var(--foreground); }
.how .seen { color: var(--sea); }
.how .inf { color: var(--brass, var(--gold)); }
.empty { padding: 1rem; color: var(--muted-foreground); }

/* The task tab */
.sum { display: flex; flex-wrap: wrap; gap: 0.75rem 1.5rem; align-items: flex-end; }
.sum .k { font: 500 0.6rem var(--font-mono, monospace); letter-spacing: 0.2em; text-transform: uppercase; color: var(--muted-foreground); }
.sum b { font-size: 1.3rem; font-weight: 600; font-variant-numeric: tabular-nums; }
.lanes { border: 1px solid var(--hair, var(--border)); border-radius: var(--radius, 10px); padding: 0.6rem 0.9rem 0.8rem; }
.axis, .lane { display: grid; grid-template-columns: 9.5rem minmax(0, 1fr); }
.axis .ticks { position: relative; height: 1.1rem; font: 0.62rem var(--font-mono, monospace); color: var(--muted-foreground); }
.axis .ticks span { position: absolute; transform: translateX(-50%); white-space: nowrap; }
.axis .ticks span:first-child { transform: none; }
.axis .ticks span:last-child { transform: translateX(-100%); }
.lane { align-items: end; min-height: 3.2rem; padding-bottom: 0.25rem; border-top: 1px dashed var(--hair, var(--border)); }
.lane .who { font-size: 0.85rem; padding-right: 0.5rem; min-width: 0; }
.lane .who b { font-weight: 600; display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lane .who span { display: block; font: 0.66rem var(--font-mono, monospace); color: var(--muted-foreground); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lane.sub .who { padding-left: 0.9rem; position: relative; }
.lane.sub .who::before { content: '↳'; position: absolute; left: 0; color: var(--muted-foreground); }
.track { position: relative; height: 2.2rem; }
.stepbar { position: absolute; bottom: 0.15rem; height: 0.55rem; border-radius: 2px; background: color-mix(in srgb, var(--seg-build, var(--sea)) 28%, transparent); border: 1px solid color-mix(in srgb, var(--seg-build, var(--sea)) 50%, transparent); }
.stepbar.alt { background: color-mix(in srgb, var(--seg-review, var(--brass)) 24%, transparent); border-color: color-mix(in srgb, var(--seg-review, var(--brass)) 50%, transparent); }
.schip { position: absolute; top: 0; font: 500 0.6rem var(--font-mono, monospace); padding: 0.03rem 0.32rem; border-radius: 4px; background: var(--card, var(--background)); border: 1px solid color-mix(in srgb, var(--brass, var(--gold)) 60%, transparent); color: var(--brass, var(--gold)); white-space: nowrap; cursor: pointer; z-index: 2; max-width: 11rem; overflow: hidden; text-overflow: ellipsis; }
.schip.inferred { border-style: dashed; }
.schip:hover, .schip.hl { background: color-mix(in srgb, var(--brass, var(--gold)) 18%, var(--card, var(--background))); z-index: 3; }
.lanes-list { display: none; }
.lanes-list > div { border-top: 1px solid var(--hair, var(--border)); padding: 0.55rem 0; }
.step { margin-top: 0.9rem; }
.step-head { display: flex; gap: 0.6rem; align-items: baseline; font-size: 0.85rem; }
.step-head .t { font: 0.72rem var(--font-mono, monospace); color: var(--muted-foreground); flex: none; }
.step-head .st { font: 500 0.58rem var(--font-mono, monospace); letter-spacing: 0.14em; text-transform: uppercase; color: var(--muted-foreground); flex: none; }
.use-row { display: grid; grid-template-columns: 3.4rem minmax(0, 1fr) auto; gap: 0.2rem 0.75rem; padding: 0.45rem 0 0.45rem 0.6rem; border-bottom: 1px solid var(--hair, var(--border)); align-items: baseline; font-size: 0.86rem; cursor: pointer; }
.use-row:hover, .use-row.hl { background: color-mix(in srgb, var(--brass, var(--gold)) 7%, transparent); }
.use-row .t { font: 0.74rem var(--font-mono, monospace); color: var(--muted-foreground); }
.use-row .how { font-size: 0.76rem; color: var(--muted-foreground); text-align: right; }

@container (max-width: 760px) {
	.stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
	.stat:nth-child(3) { border-left: 0; }
	.stat:nth-child(n + 3) { border-top: 1px solid var(--hair, var(--border)); }
	.list-head { display: none; }
	.sk { grid-template-columns: minmax(0, 1fr) auto; gap: 0.4rem 0.75rem; }
	.sk .c-h, .sk .c-spark { display: none; }
	.sk .use { grid-column: 1; grid-row: 2; text-align: left; }
	.sk .use .last { display: inline; margin-left: 0.4rem; }
	.sk .c-sw { grid-column: 2; grid-row: 1 / span 2; }
	.two { grid-template-columns: minmax(0, 1fr); gap: 0; }
	.matrix-wrap, .matrix-legend { display: none; }
	.role-pick { display: block; margin-top: 1rem; }
	.bar-row { grid-template-columns: minmax(5rem, 9rem) minmax(0, 1fr) 2rem; }
}
@container (max-width: 560px) {
	.lanes { display: none; }
	.lanes-list { display: block; }
	.use-row { grid-template-columns: 3rem minmax(0, 1fr); }
	.use-row .how { grid-column: 2; text-align: left; }
	.sheet { top: auto; left: 0; width: 100%; max-height: 88%; border-left: 0; border-top: 1px solid var(--hair, var(--border)); border-radius: 1rem 1rem 0 0; padding: 1.2rem 1rem 2rem; }
}
`;

const SOURCES = {
	firstmate: {
		label: 'Firstmate',
		blurb: 'In Firstmate’s .agents/skills; Claude Code sees them through .claude/skills.'
	},
	wheelhouse: {
		label: 'Wheelhouse',
		blurb: 'Installed and kept current by Wheelhouse (Settings → Agent material).'
	},
	yours: {
		label: 'Yours',
		blurb: 'Your own: ~/.claude/skills for Claude Code, ~/.agents/skills for the other harnesses.'
	},
	project: {
		label: 'Project',
		blurb: 'Kept in a project’s repository, so only the crew working there get them.'
	},
	plugin: {
		label: 'Plugin',
		blurb: 'Inside a Claude Code plugin; on while the plugin is enabled.'
	}
};

const VIA = {
	invoked: ['seen', 'Seen', 'skill call'],
	typed: ['seen', 'Seen', 'typed /name'],
	read: ['inf', 'Inferred', 'read SKILL.md']
};

const SKILL_PAGE = '/plugins/skills/skills';
const TASK_TAB = 'plugin:skills/task';

/** An element with a class and text. */
function h(tag, cls, text) {
	const n = document.createElement(tag);
	if (cls) n.className = cls;
	if (text !== undefined && text !== null) n.textContent = String(text);
	return n;
}

/** An element with children (nodes or text). */
function el(tag, cls, ...kids) {
	const n = h(tag, cls);
	for (const k of kids.flat(Infinity))
		if (k !== null && k !== undefined && k !== false) n.append(k);
	return n;
}

function button(label, cls, onClick, attrs = {}) {
	const b = h('button', cls, label);
	b.type = 'button';
	for (const [k, v] of Object.entries(attrs)) b.setAttribute(k, v);
	b.addEventListener('click', onClick);
	return b;
}

function link(href, text, cls) {
	const a = h('a', cls, text);
	a.href = href;
	return a;
}

function svg(d, cls) {
	const ns = 'http://www.w3.org/2000/svg';
	const s = document.createElementNS(ns, 'svg');
	s.setAttribute('viewBox', '0 0 24 24');
	s.setAttribute('aria-hidden', 'true');
	s.setAttribute('fill', 'none');
	s.setAttribute('stroke', 'currentColor');
	s.setAttribute('stroke-width', '2.4');
	s.setAttribute('stroke-linecap', 'round');
	if (cls) s.setAttribute('class', cls);
	const p = document.createElementNS(ns, 'path');
	p.setAttribute('d', d);
	s.append(p);
	return s;
}

/** A 12-week sparkline. */
function spark(vals) {
	const ns = 'http://www.w3.org/2000/svg';
	const w = 88;
	const ht = 22;
	const max = Math.max(1, ...vals);
	const step = w / Math.max(1, vals.length - 1);
	const pts = vals.map((v, i) => [i * step, ht - 2 - (v / max) * (ht - 5)]);
	const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ');
	const s = document.createElementNS(ns, 'svg');
	s.setAttribute('class', 'spark');
	s.setAttribute('viewBox', `0 0 ${w} ${ht}`);
	s.setAttribute('aria-hidden', 'true');
	const fill = document.createElementNS(ns, 'path');
	fill.setAttribute('class', 'fill');
	fill.setAttribute('d', `${d} L${w} ${ht} L0 ${ht} Z`);
	const line = document.createElementNS(ns, 'path');
	line.setAttribute('d', d);
	s.append(fill, line);
	return s;
}

function toggle(on, label, onClick, o = {}) {
	return button('', `switch${o.small ? ' sm' : ''}`, onClick, {
		role: 'switch',
		'aria-checked': String(!!on),
		'aria-label': label,
		...(o.disabled ? { disabled: '' } : {})
	});
}

/** A skill's name, its plugin part quieter. */
function nameNode(name, cls = 'name') {
	const n = h('span', cls);
	const i = name.indexOf(':');
	if (i > 0) n.append(h('span', 'ns', `${name.slice(0, i)}:`), name.slice(i + 1));
	else n.textContent = name;
	return n;
}

function srcBadge(s) {
	const b = h(
		'span',
		'src',
		s.source === 'project' ? (s.project ?? 'Project') : SOURCES[s.source]?.label
	);
	b.dataset.s = s.source;
	return b;
}

function harnessMarks(s, harnesses) {
	return el(
		'span',
		'harn',
		harnesses.map((x) => {
			const on = s.harnesses.includes(x.id);
			const m = h('span', `h${on ? ' on' : ''}`, x.short);
			m.title = `${x.name}${on ? '' : ': not where it looks'}`;
			return m;
		})
	);
}

const pad = (n) => String(n).padStart(2, '0');
/** A time as the captain reads it: the time today, else the day. */
function when(ms, now = Date.now()) {
	if (!ms) return 'never';
	const d = new Date(ms);
	const t = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
	if (new Date(now).toDateString() === d.toDateString()) return `today ${t}`;
	const hours = Math.floor((now - ms) / 3_600_000);
	if (hours < 24) return `${Math.max(1, hours)}h ago`;
	const days = Math.floor(hours / 24);
	if (days < 7) return `${days}d ago`;
	return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

const clock = (ms) => {
	const d = new Date(ms);
	return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The settings the page works with: the provider's, with the captain's
 * unsaved or not-yet-read-back changes over them.
 */
function effective(data, local) {
	const s = data?.settings ?? { off: [], not: {} };
	const out = { off: local.off ?? s.off, not: {} };
	for (const r of data?.roles ?? []) out.not[r.id] = local[r.setting] ?? s.not[r.id] ?? [];
	return out;
}

class SkillsPage extends HTMLElement {
	constructor() {
		super();
		this.root = this.attachShadow({ mode: 'open' });
		this._data = null;
		const q = new URLSearchParams(location.search);
		this.state = {
			tab: ['catalogue', 'roles', 'usage'].includes(q.get('tab')) ? q.get('tab') : 'catalogue',
			q: '',
			harness: 'all',
			src: 'all',
			show: 'all',
			sheet: q.get('skill'),
			role: 'ship'
		};
		/** Settings changed here, by key, until the provider's answer has them. */
		this.local = {};
		this.message = null;
	}

	set data(v) {
		this._data = v;
		// A change the provider now reports is no longer only ours.
		const s = v?.settings;
		if (s) {
			const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
			if (this.local.off && same(this.local.off, s.off)) delete this.local.off;
			for (const r of v.roles ?? []) {
				const mine = this.local[r.setting];
				if (mine && same(mine, s.not[r.id] ?? [])) delete this.local[r.setting];
			}
		}
		this.render();
	}
	get data() {
		return this._data;
	}

	connectedCallback() {
		this.render();
	}

	set(patch) {
		Object.assign(this.state, patch);
		this.render();
	}

	/**
	 * Save one settings list, from the captain's click: shown at once, and
	 * saved through the host before anything else awaits.
	 */
	save(key, list, said) {
		const sorted = [...new Set(list)].sort();
		const before = this.local[key];
		this.local[key] = sorted;
		const p = this.host?.saveSettings
			? this.host.saveSettings({ [key]: sorted.join(', ') })
			: Promise.resolve({ ok: false, error: 'This Wheelhouse cannot save plugin settings.' });
		this.message = { ok: true, text: 'Saving…' };
		this.render();
		p.then((r) => {
			if (r.ok) this.message = { ok: true, text: said };
			else {
				if (before === undefined) delete this.local[key];
				else this.local[key] = before;
				this.message = { ok: false, text: r.error };
			}
			this.render();
		});
	}

	setOff(name, off) {
		const s = effective(this._data, this.local);
		const list = off ? [...s.off, name] : s.off.filter((x) => x !== name);
		this.save(
			'off',
			list,
			off ? `${name} is off for the crew.` : `${name} is on for the crew again.`
		);
	}

	setGiven(name, role, given) {
		const r = this._data.roles.find((x) => x.id === role);
		const s = effective(this._data, this.local);
		const held = s.not[role] ?? [];
		const list = given ? held.filter((x) => x !== name) : [...held, name];
		this.save(
			r.setting,
			list,
			given ? `${name} is given to ${r.name} again.` : `${name} is no longer given to ${r.name}.`
		);
	}

	render() {
		if (!this.isConnected) return;
		const keep =
			this.root.activeElement?.id === 'q' ? this.root.activeElement.selectionStart : null;
		const d = this._data;
		const style = h('style', '', STYLE);
		if (!d) {
			this.root.replaceChildren(style, h('p', 'muted', 'Reading the skills…'));
			return;
		}
		const tabs = el(
			'div',
			'tabs',
			[
				['catalogue', 'Catalogue'],
				['roles', 'Crew roles'],
				['usage', 'Usage']
			].map(([id, label]) =>
				button(label, 'tab', () => this.set({ tab: id }), {
					role: 'tab',
					'aria-selected': String(this.state.tab === id)
				})
			)
		);
		tabs.setAttribute('role', 'tablist');
		tabs.setAttribute('aria-label', 'Skills');
		const body =
			this.state.tab === 'roles'
				? this.roles(d)
				: this.state.tab === 'usage'
					? this.usage(d)
					: this.catalogue(d);
		const status = h(
			'p',
			`status ${this.message ? (this.message.ok ? 'ok' : 'error') : ''}`,
			this.message?.text ?? ''
		);
		status.setAttribute('role', 'status');
		const sheet = this.state.sheet ? this.sheet(d, this.state.sheet) : [];
		this.root.replaceChildren(style, tabs, body, status, ...sheet);
		if (keep !== null) {
			const q = this.root.getElementById('q');
			q?.focus();
			q?.setSelectionRange(keep, keep);
		}
	}

	head(title, em, lede) {
		return el(
			'div',
			'',
			el('h1', '', `${title} `, h('em', '', em)),
			h('p', 'lede', lede),
			this._data.reading
				? h('p', 'xs muted', 'Still reading the crew’s transcripts; the counts fill in as it goes.')
				: null
		);
	}

	catalogue(d) {
		const s = effective(d, this.local);
		const off = new Set(s.off);
		const skills = d.skills;
		const givenCount = (k) =>
			d.roles.filter((r) => !off.has(k.name) && !(s.not[r.id] ?? []).includes(k.name)).length;
		const q = this.state.q.trim().toLowerCase();
		const list = skills.filter(
			(k) =>
				(this.state.src === 'all' || k.source === this.state.src) &&
				(this.state.harness === 'all' || k.harnesses.includes(this.state.harness)) &&
				(this.state.show === 'all' ||
					(this.state.show === 'off' ? off.has(k.name) : !off.has(k.name) && !k.uses30)) &&
				(!q || `${k.name} ${k.description}`.toLowerCase().includes(q))
		);
		const used = skills.filter((k) => k.uses30).length;
		const idle = skills.filter((k) => !k.uses30 && !off.has(k.name)).length;
		const uses = skills.reduce((n, k) => n + k.uses30, 0);
		const stat = (k, n, sub) =>
			el('div', 'stat', h('div', 'k', k), h('div', 'n', n), h('div', 'd', sub));
		const stats = el(
			'div',
			'stats',
			stat('Aboard', skills.length, `${skills.length - off.size} on · ${off.size} off`),
			stat(
				'Used · 30 days',
				used,
				`${plural(uses, 'use')} across ${plural(d.usage.tasksWithUses, 'task')}`
			),
			stat('Idle', idle, 'on, not used in 30 days'),
			stat(
				'Harnesses',
				d.harnesses.filter((x) => skills.some((k) => k.harnesses.includes(x.id))).length,
				d.harnesses.map((x) => x.name).join(', ')
			)
		);
		const search = h('input');
		search.type = 'search';
		search.id = 'q';
		search.placeholder = 'Search names and descriptions';
		search.setAttribute('aria-label', 'Search skills');
		search.value = this.state.q;
		search.addEventListener('input', () => this.set({ q: search.value }));
		const harness = h('select');
		harness.setAttribute('aria-label', 'Harness');
		for (const [v, label] of [
			['all', 'Every harness'],
			...d.harnesses.map((x) => [x.id, x.name])
		]) {
			const o = h('option', '', label);
			o.value = v;
			o.selected = this.state.harness === v;
			harness.append(o);
		}
		harness.addEventListener('change', () => this.set({ harness: harness.value }));
		const chip = (key, val) =>
			button(
				'',
				'chip',
				() => this.set({ [key]: this.state[key] === val && val !== 'all' ? 'all' : val }),
				{
					'aria-pressed': String(this.state[key] === val)
				}
			);
		const chips = el(
			'div',
			'chips',
			[
				['all', 'All', skills.length],
				...Object.keys(SOURCES).map((k) => [
					k,
					SOURCES[k].label,
					skills.filter((x) => x.source === k).length
				])
			]
				.filter(([k, , n]) => k === 'all' || n)
				.map(([k, label, n]) => {
					const b = chip('src', k);
					b.append(label, h('span', 'c', n));
					return b;
				}),
			[
				['idle', 'Idle'],
				['off', 'Off']
			].map(([k, label]) => {
				const b = chip('show', k);
				b.textContent = label;
				return b;
			})
		);
		const filters = el('div', 'filters', el('div', 'search', search), harness, chips);
		const row = (k) => {
			const isOff = off.has(k.name);
			const n = givenCount(k);
			const r = el(
				'div',
				`sk${isOff ? ' is-off' : ''}`,
				el(
					'div',
					'',
					nameNode(k.name),
					h('div', 'desc', k.description || 'No description.'),
					el(
						'div',
						'meta',
						srcBadge(k),
						k.pluginOn === false ? h('span', 'flag', 'Plugin off') : null,
						!k.invocable ? h('span', 'flag', 'Model only') : null,
						!k.uses30 && !isOff ? h('span', 'flag', 'Not used in 30 days') : null,
						h(
							'span',
							'xs muted',
							isOff ? 'Off for the crew' : n ? `Given to ${plural(n, 'role')}` : 'Given to no role'
						)
					)
				),
				el('div', 'c-h', harnessMarks(k, d.harnesses)),
				el('div', 'c-spark', spark(k.spark)),
				el(
					'div',
					'use',
					h('b', '', k.uses30),
					' ',
					h('span', 'xs muted', k.uses30 === 1 ? 'use' : 'uses'),
					h('span', 'last', when(k.last, d.at))
				),
				el(
					'div',
					'c-sw',
					toggle(!isOff, `${isOff ? 'Turn on' : 'Turn off'} ${k.name}`, (e) => {
						e.stopPropagation();
						this.setOff(k.name, !isOff);
					})
				)
			);
			r.tabIndex = 0;
			r.addEventListener('click', () => this.set({ sheet: k.name }));
			r.addEventListener('keydown', (e) => {
				if (e.key === 'Enter' && e.target === r) this.set({ sheet: k.name });
			});
			return r;
		};
		const groups =
			this.state.src === 'all'
				? Object.keys(SOURCES).flatMap((key) => {
						const arr = list.filter((k) => k.source === key);
						if (!arr.length) return [];
						const b = h('span', 'src', SOURCES[key].label);
						b.dataset.s = key;
						return [
							el(
								'div',
								'group',
								b,
								h('span', 'gl', SOURCES[key].blurb),
								h('span', 'num', arr.length)
							),
							...arr.map(row)
						];
					})
				: list.map(row);
		const listEl = el(
			'div',
			'list',
			el(
				'div',
				'list-head',
				h('span', '', 'Skill'),
				h('span', '', 'Harnesses'),
				h('span', '', '12 weeks'),
				h('span', '', '30 days'),
				h('span', '', 'On')
			),
			groups.length ? groups : h('p', 'empty', 'No skill matches.')
		);
		return el(
			'div',
			'',
			this.head(
				'Skills',
				'aboard',
				'Every skill your crew can reach, wherever it came from, which roles are given it, and whether anyone uses it.'
			),
			stats,
			filters,
			listEl,
			el(
				'details',
				'',
				h('summary', '', 'Where these come from, harness by harness'),
				el(
					'table',
					'mini',
					el(
						'thead',
						'',
						el(
							'tr',
							'',
							h('th', '', 'Harness'),
							h('th', '', 'Reads skills from'),
							h('th', '', 'A use, here')
						)
					),
					el(
						'tbody',
						'',
						[
							[
								'Claude Code',
								'~/.claude/skills, a checkout’s .claude/skills, enabled plugins',
								'Read from its transcript: a skill call, a typed /name, or a read of SKILL.md'
							],
							[
								'Codex',
								'~/.agents/skills, ~/.codex/skills, a checkout’s .agents/skills',
								'Not read yet'
							],
							[
								'Pi',
								'~/.agents/skills, ~/.pi/agent/skills, a checkout’s .agents/skills',
								'Not read yet'
							],
							[
								'OpenCode',
								'~/.agents/skills, ~/.config/opencode/skills, a checkout’s .agents/skills',
								'Not read yet'
							]
						].map((r) =>
							el(
								'tr',
								'',
								r.map((c) => h('td', 'small', c))
							)
						)
					)
				)
			)
		);
	}

	roles(d) {
		const s = effective(d, this.local);
		const off = new Set(s.off);
		const given = (k, r) => !off.has(k.name) && !(s.not[r.id] ?? []).includes(k.name);
		const cards = el(
			'div',
			'role-cards',
			d.roles.map((r) => {
				const n = d.skills.filter((k) => given(k, r) && k.pluginOn !== false).length;
				const usage = d.usage.byRole.find((x) => x.role === r.id);
				return el(
					'div',
					'role-card',
					el('div', 'rk', h('b', '', r.name), h('span', 'xs muted mono', plural(n, 'skill'))),
					h('div', 'xs muted', r.hint),
					h(
						'div',
						'xs muted',
						usage
							? `${usage.usedGiven} of them used in 30 days${usage.tasks !== null ? ` · ${plural(usage.tasks, 'task')} read` : ''}`
							: ''
					)
				);
			})
		);
		const check = 'M5 12.5l4.5 4.5L19 7.5';
		const dash = 'M7 12h10';
		const cell = (k, r) => {
			const v = off.has(k.name) ? 'off' : given(k, r) ? 'on' : 'none';
			const b = button(
				'',
				'cell',
				() => {
					if (v !== 'off') this.setGiven(k.name, r.id, v !== 'on');
				},
				{
					'aria-label': `${k.name} for ${r.name}: ${v === 'on' ? 'given' : v === 'off' ? 'off for the crew' : 'not given'}`,
					...(v === 'off' ? { disabled: '' } : {})
				}
			);
			b.dataset.v = v;
			if (v === 'on') b.append(svg(check));
			if (v === 'off') b.append(svg(dash));
			return b;
		};
		const grouped = Object.keys(SOURCES)
			.map((key) => [key, d.skills.filter((k) => k.source === key)])
			.filter(([, arr]) => arr.length);
		const matrix = el(
			'div',
			'matrix-wrap',
			el(
				'table',
				'matrix',
				el(
					'thead',
					'',
					el(
						'tr',
						'',
						h('th', '', 'Skill'),
						d.roles.map((r) => el('th', '', r.name, h('span', 'rh', r.hint))),
						h('th', '', 'Used')
					)
				),
				el(
					'tbody',
					'',
					grouped.map(([key, arr]) => [
						el(
							'tr',
							'grp',
							(() => {
								const td = h('td', '', SOURCES[key].label);
								td.colSpan = d.roles.length + 2;
								return td;
							})()
						),
						...arr.map((k) => {
							const name = link(`?skill=${encodeURIComponent(k.name)}`, '', '');
							name.append(nameNode(k.name, ''));
							name.style.color = 'inherit';
							name.addEventListener('click', (e) => {
								e.preventDefault();
								this.set({ sheet: k.name });
							});
							return el(
								'tr',
								'',
								el('td', 'sn', name),
								d.roles.map((r) => el('td', '', cell(k, r))),
								h('td', 'num small muted', k.uses30)
							);
						})
					])
				)
			)
		);
		const picked = d.roles.find((r) => r.id === this.state.role) ?? d.roles[0];
		const pick = h('select');
		pick.setAttribute('aria-label', 'Role');
		for (const r of d.roles) {
			const o = h('option', '', `${r.name} · ${r.hint}`);
			o.value = r.id;
			o.selected = r.id === picked.id;
			pick.append(o);
		}
		pick.addEventListener('change', () => this.set({ role: pick.value }));
		const phone = el(
			'div',
			'role-pick',
			pick,
			el(
				'div',
				'toggles',
				grouped.map(([key, arr]) => [
					el('div', '', h('span', 'xs muted', SOURCES[key].label)),
					...arr.map((k) =>
						el(
							'div',
							'',
							el(
								'div',
								'grow',
								nameNode(k.name),
								h('small', '', `${plural(k.uses30, 'use')} · ${when(k.last, d.at)}`)
							),
							toggle(
								given(k, picked),
								`${k.name} for ${picked.name}`,
								() => this.setGiven(k.name, picked.id, !given(k, picked)),
								{
									small: true,
									disabled: off.has(k.name)
								}
							)
						)
					)
				])
			)
		);
		const legend = el(
			'div',
			'legend matrix-legend',
			el(
				'span',
				'',
				(() => {
					const c = h('span', 'cell');
					c.dataset.v = 'on';
					c.append(svg(check));
					return c;
				})(),
				'Given'
			),
			el(
				'span',
				'',
				(() => {
					const c = h('span', 'cell');
					c.dataset.v = 'none';
					return c;
				})(),
				'Not given'
			),
			el(
				'span',
				'',
				(() => {
					const c = h('span', 'cell');
					c.dataset.v = 'off';
					c.append(svg(dash));
					return c;
				})(),
				'Off for the crew (Catalogue)'
			)
		);
		return el(
			'div',
			'',
			this.head(
				'Crew',
				'roles',
				'Which skills each kind of crewmate is given. A role is given every skill that is on, unless you hold one back from it here.'
			),
			cards,
			el(
				'div',
				'note',
				h('b', '', 'Advisory for now. '),
				'These lists are kept by this plugin and measure given against used, on the Usage tab and each task’s Skills tab. Firstmate does not read them yet, so they change nothing a worker is launched with.'
			),
			phone,
			matrix,
			legend
		);
	}

	usage(d) {
		const s = effective(d, this.local);
		const off = new Set(s.off);
		const u = d.usage;
		const stat = (k, n, sub) =>
			el('div', 'stat', h('div', 'k', k), h('div', 'n', n), h('div', 'd', sub));
		const top = [...d.skills, ...d.unknown]
			.filter((k) => k.uses30)
			.sort((a, b) => b.uses30 - a.uses30)
			.slice(0, 12);
		const max = top[0]?.uses30 ?? 1;
		const bars = top.length
			? el(
					'div',
					'bars',
					top.map((k) => {
						const b = button('', 'bar-row', () => this.set({ sheet: k.name }));
						const track = el('span', 'track-bar');
						const seen = h('i');
						seen.style.width = `${(k.seen30 / max) * 100}%`;
						const inf = h('i', 'inf');
						inf.style.width = `${(k.inferred30 / max) * 100}%`;
						track.append(seen, inf);
						b.append(nameNode(k.name, 'bn'), track, h('span', 'bv', k.uses30));
						b.title = `${k.name}: ${k.seen30} seen, ${k.inferred30} inferred`;
						return b;
					})
				)
			: h('p', 'small muted', 'No skill was used in the last 30 days, in the transcripts read.');
		const roleName = (id) => d.roles.find((r) => r.id === id)?.name ?? id;
		const byRole = el(
			'table',
			'mini',
			el(
				'thead',
				'',
				el('tr', '', h('th', '', 'Role'), h('th', 'r', 'Given'), h('th', 'r', 'Used'))
			),
			el(
				'tbody',
				'',
				u.byRole.map((r) => {
					const m = el('span', 'meter');
					const i = h('i');
					i.style.width = `${r.given ? (r.usedGiven / r.given) * 100 : 0}%`;
					m.append(i);
					return el(
						'tr',
						'',
						el(
							'td',
							'',
							roleName(r.role),
							h('div', 'xs muted', r.tasks === null ? 'its own sessions' : plural(r.tasks, 'task'))
						),
						h('td', 'r', r.given),
						el('td', 'r', String(r.usedGiven), m)
					);
				})
			)
		);
		const notGiven = u.usedNotGiven.length
			? el(
					'table',
					'mini',
					el(
						'tbody',
						'',
						u.usedNotGiven.map((x) => {
							const r = d.roles.find((y) => y.id === x.role);
							const isOff = off.has(x.skill);
							const known = d.skills.some((k) => k.name === x.skill);
							const held = (s.not[x.role] ?? []).includes(x.skill);
							return el(
								'tr',
								'',
								el(
									'td',
									'',
									nameNode(x.skill),
									h('div', 'xs muted', `${r?.name ?? x.role} · ${plural(x.tasks, 'task')}`)
								),
								el(
									'td',
									'r',
									!known
										? h('span', 'xs muted', 'Not on this computer')
										: isOff
											? button('Turn on', 'btn', () => this.setOff(x.skill, false))
											: held
												? button('Give it', 'btn', () => this.setGiven(x.skill, x.role, true))
												: h('span', 'xs muted', 'Given now')
								)
							);
						})
					)
				)
			: h('p', 'small muted', 'None: every role kept to what it was given.');
		const idle = d.skills.filter((k) => !k.uses30 && !off.has(k.name) && k.pluginOn !== false);
		const idleList = idle.length
			? el(
					'div',
					'list',
					idle.map((k) => {
						const r = el(
							'div',
							'sk',
							el(
								'div',
								'',
								nameNode(k.name),
								el(
									'div',
									'meta',
									srcBadge(k),
									h('span', 'xs muted', `last used ${when(k.last, d.at)}`)
								)
							),
							el(
								'div',
								'c-sw',
								toggle(true, `Turn off ${k.name}`, (e) => {
									e.stopPropagation();
									this.setOff(k.name, true);
								})
							)
						);
						r.style.gridTemplateColumns = 'minmax(0, 1fr) auto';
						r.addEventListener('click', () => this.set({ sheet: k.name }));
						return r;
					})
				)
			: h('p', 'small muted', 'Every skill that is on was used.');
		const harnessName = (id) => d.harnesses.find((x) => x.id === id)?.name ?? id;
		const byHarness = el(
			'table',
			'mini',
			el(
				'thead',
				'',
				el(
					'tr',
					'',
					h('th', '', 'Harness'),
					h('th', 'r', 'Tasks'),
					h('th', 'r', 'Uses'),
					h('th', '', 'How a use is counted')
				)
			),
			el(
				'tbody',
				'',
				u.byHarness
					.filter((x) => x.tasks || x.harness === 'claude')
					.map((x) =>
						el(
							'tr',
							'',
							h('td', '', harnessName(x.harness)),
							h('td', 'r', x.tasks),
							h('td', 'r', x.read ? x.uses : '—'),
							el(
								'td',
								'small how',
								x.read
									? [
											h('span', 'seen', 'Seen'),
											' · a skill call or a typed /name; ',
											h('span', 'inf', 'Inferred'),
											' · a read of SKILL.md'
										]
									: 'Not read yet: only Claude Code transcripts are read for now.'
							)
						)
					)
			)
		);
		const share = u.uses30 ? Math.round((u.inferred30 / u.uses30) * 100) : 0;
		return el(
			'div',
			'',
			this.head(
				'Which skills',
				'earn their keep',
				'Uses over the last 30 days, from the crew’s Claude Code transcripts: a skill call or a typed /name is seen; a read of a skill’s SKILL.md is counted too, and marked inferred.'
			),
			el(
				'div',
				'stats',
				stat(
					'Uses',
					u.uses30,
					`${plural(u.tasksWithUses, 'task')} of ${u.tasksRead} read, and Firstmate’s ${u.firstmateUses}`
				),
				stat(
					'Per task',
					u.tasksWithUses
						? (
								u.byRole.filter((r) => r.tasks).reduce((n, r) => n + r.used, 0) /
								Math.max(1, u.tasksWithUses)
							).toFixed(1)
						: '0',
					'skills used, on average'
				),
				stat('Typed', u.typed30, 'as a /name'),
				stat('Inferred', `${share}%`, 'counted from a SKILL.md read')
			),
			el(
				'div',
				'two',
				el(
					'div',
					'',
					h('div', 'label', 'Most used'),
					bars,
					el(
						'div',
						'legend',
						el('span', '', h('span', 'swatch'), 'Seen'),
						el('span', '', h('span', 'swatch inf'), 'Inferred')
					)
				),
				el(
					'div',
					'',
					h('div', 'label', 'Given vs used, by role'),
					byRole,
					h('div', 'label', 'Used but not given'),
					notGiven
				)
			),
			h('div', 'label', 'On, but nobody used them'),
			idleList,
			h('div', 'label', 'By harness'),
			byHarness
		);
	}

	sheet(d, name) {
		const k = d.skills.find((x) => x.name === name) ?? d.unknown.find((x) => x.name === name);
		const close = () => {
			this.set({ sheet: null });
		};
		const scrim = h('div', 'scrim');
		scrim.addEventListener('click', close);
		const panel = h('aside', 'sheet');
		panel.setAttribute('role', 'dialog');
		panel.setAttribute('aria-label', name);
		panel.addEventListener('keydown', (e) => {
			if (e.key === 'Escape') close();
		});
		const x = button('', 'close', close, { 'aria-label': 'Close' });
		x.append(svg('M6 6l12 12M18 6L6 18'));
		if (!k) {
			panel.append(
				el('div', 'sheet-head', el('div', 'grow', nameNode(name, 'name title')), x),
				h('p', 'muted', 'This skill is not on this computer now.')
			);
			return [scrim, panel];
		}
		const known = d.skills.includes(k);
		const s = effective(d, this.local);
		const isOff = s.off.includes(k.name);
		const owner = !known
			? 'Not on this computer now; the crew used it from somewhere else.'
			: k.source === 'firstmate'
				? 'Firstmate’s own: its file comes with Firstmate and changes when Firstmate updates.'
				: k.source === 'wheelhouse'
					? 'Wheelhouse installs and updates this one (Settings → Agent material).'
					: k.source === 'plugin'
						? `Part of the ${k.plugin} Claude Code plugin${k.pluginOn === false ? ', which is off' : ''}.`
						: k.source === 'project'
							? `Kept in the ${k.project} repository, so only the crew working there get it.`
							: 'Yours: in your own skills folder for each harness marked.';
		panel.append(
			el(
				'div',
				'sheet-head',
				el(
					'div',
					'grow',
					nameNode(k.name, 'name title'),
					known ? el('div', 'row', srcBadge(k), harnessMarks(k, d.harnesses)) : null
				),
				x
			),
			known ? h('p', '', k.description || 'No description.') : null,
			h('p', 'xs muted', owner)
		);
		if (known) {
			panel.append(
				h('div', 'label', 'Who gets it'),
				el(
					'div',
					'toggles',
					el(
						'div',
						'',
						el(
							'div',
							'grow',
							h('b', '', 'On for the crew'),
							h(
								'small',
								'',
								isOff ? 'Off: no role is given it.' : 'On: the roles below are given it.'
							)
						),
						toggle(!isOff, `${isOff ? 'Turn on' : 'Turn off'} ${k.name}`, () =>
							this.setOff(k.name, !isOff)
						)
					),
					d.roles.map((r) => {
						const g = !isOff && !(s.not[r.id] ?? []).includes(k.name);
						return el(
							'div',
							'',
							el('div', 'grow', r.name, h('small', '', r.hint)),
							toggle(g, `${k.name} for ${r.name}`, () => this.setGiven(k.name, r.id, !g), {
								small: true,
								disabled: isOff
							})
						);
					})
				)
			);
		}
		panel.append(
			h('div', 'label', 'Used'),
			el(
				'div',
				'row',
				h('b', 'num', k.uses30),
				h('span', 'small muted', `in 30 days · last ${when(k.last, d.at)}`),
				h('span', 'grow'),
				spark(k.spark)
			),
			k.tasks.length
				? el(
						'table',
						'mini',
						el(
							'tbody',
							'',
							k.tasks.map((t) =>
								el(
									'tr',
									'',
									el(
										'td',
										'',
										link(
											`/tasks/${encodeURIComponent(t.id)}?tab=${encodeURIComponent(TASK_TAB)}`,
											t.title
										),
										h('div', 'xs muted mono', t.id)
									),
									el(
										'td',
										'r xs muted how',
										h('span', VIA[t.via][0], VIA[t.via][1]),
										` · ${VIA[t.via][2]}`,
										h('div', '', when(t.at, d.at))
									)
								)
							)
						)
					)
				: h('p', 'small muted', 'No task used it in the transcripts read.')
		);
		if (known) {
			panel.append(
				h('div', 'label', 'Where it lives'),
				el(
					'dl',
					'kv',
					k.places.flatMap((p) => [
						h(
							'dt',
							'',
							p.harnesses.map((id) => d.harnesses.find((x) => x.id === id)?.name ?? id).join(', ')
						),
						h('dd', '', p.file)
					])
				),
				k.excerpt
					? el('details', '', h('summary', '', 'SKILL.md'), h('pre', 'md', k.excerpt))
					: null
			);
		}
		queueMicrotask(() => x.focus());
		return [scrim, panel];
	}
}

class SkillsTask extends HTMLElement {
	constructor() {
		super();
		this.root = this.attachShadow({ mode: 'open' });
		this._data = null;
		this.hl = null;
		this.width = 0;
		// The lanes' chips are laid out for the width they have: lay them out again when it changes.
		this.resized =
			typeof ResizeObserver === 'undefined'
				? null
				: new ResizeObserver(() => {
						if (Math.abs(this.clientWidth - this.width) > 40) this.render();
					});
	}

	disconnectedCallback() {
		this.resized?.disconnect();
	}

	set data(v) {
		this._data = v;
		this.render();
	}
	get data() {
		return this._data;
	}

	connectedCallback() {
		this.resized?.observe(this);
		this.render();
	}

	highlight(key) {
		this.hl = this.hl === key ? null : key;
		for (const n of this.root.querySelectorAll('[data-hl]'))
			n.classList.toggle('hl', n.dataset.hl === this.hl);
	}

	render() {
		if (!this.isConnected) return;
		this.width = this.clientWidth;
		const d = this._data;
		const style = h('style', '', STYLE);
		if (!d) {
			this.root.replaceChildren(style, h('p', 'muted', 'Reading the transcript…'));
			return;
		}
		if (!d.readable) {
			this.root.replaceChildren(
				style,
				h('p', '', `This task’s worker ran on ${d.harnessName}.`),
				h(
					'p',
					'small muted',
					'Skills reads Claude Code transcripts only for now, so it cannot say which skills this worker used.'
				)
			);
			return;
		}
		const used = new Set(d.uses.map((u) => u.skill));
		const meter = el('span', 'meter');
		const mi = h('i');
		mi.style.width = `${d.given ? (d.usedGiven / d.given) * 100 : 0}%`;
		meter.append(mi);
		const skillLink = (name) => {
			const a = link(`${SKILL_PAGE}?skill=${encodeURIComponent(name)}`, '', '');
			a.append(nameNode(name, 'mono'));
			a.style.color = 'inherit';
			return a;
		};
		const summary = el(
			'div',
			'sum',
			el(
				'div',
				'',
				h('div', 'k', 'Used'),
				el(
					'div',
					'',
					h('b', '', used.size),
					' ',
					h('span', 'muted small', `skills · ${d.usedGiven} of ${d.given} given`),
					meter
				)
			),
			el(
				'div',
				'',
				h('div', 'k', 'Uses'),
				el(
					'div',
					'',
					h('b', '', d.uses.length),
					' ',
					h(
						'span',
						'muted small',
						`across ${plural(d.agents.filter((a) => a.uses).length, 'agent')}`
					)
				)
			),
			el('div', '', h('div', 'k', 'Role'), h('div', 'small', `${d.role.name} · ${d.harnessName}`))
		);
		const parts = [style, summary];
		if (!d.uses.length) {
			parts.push(
				h('p', 'small muted', d.note ?? 'No skill was used in this task’s transcript yet.')
			);
		} else {
			parts.push(h('div', 'label', 'Per step, per agent'), this.lanes(d), this.lanesList(d));
			parts.push(
				el(
					'div',
					'legend',
					el(
						'span',
						'',
						(() => {
							const c = h('span', 'schip', 'skill');
							c.style.position = 'static';
							c.style.transform = 'none';
							return c;
						})(),
						'Seen in the transcript'
					),
					el(
						'span',
						'',
						(() => {
							const c = h('span', 'schip inferred', 'skill');
							c.style.position = 'static';
							c.style.transform = 'none';
							return c;
						})(),
						'Inferred from a SKILL.md read'
					)
				)
			);
			parts.push(h('div', 'label', 'Step by step'), this.steps(d, skillLink));
		}
		parts.push(
			el(
				'div',
				'two',
				el(
					'div',
					'',
					h('div', 'label', 'Used, not given'),
					d.usedNotGiven.length
						? el(
								'div',
								'',
								el(
									'div',
									'avail',
									d.usedNotGiven.map((n) => h('span', 'a u', n))
								),
								h(
									'p',
									'xs muted',
									'The worker reached for these though its role holds them back. Give them to the role on the Skills page if they belong.'
								)
							)
						: h('p', 'small muted', 'None: the worker kept to what it was given.')
				),
				el(
					'div',
					'',
					h('div', 'label', `Given, not used (${d.givenNotUsed.length})`),
					d.givenNotUsed.length
						? el(
								'details',
								'',
								h('summary', '', `Show ${plural(d.givenNotUsed.length, 'skill')}`),
								el(
									'div',
									'avail',
									d.givenNotUsed.map((n) =>
										link(`${SKILL_PAGE}?skill=${encodeURIComponent(n)}`, n, 'a')
									)
								)
							)
						: h('p', 'small muted', 'Every given skill was used.')
				)
			)
		);
		this.root.replaceChildren(...parts);
	}

	span(d) {
		const from = d.start ?? d.uses[0]?.at ?? Date.now();
		const to = Math.max(d.end ?? from, from + 60_000);
		return { from, to, pct: (t) => Math.min(100, Math.max(0, ((t - from) / (to - from)) * 100)) };
	}

	lanes(d) {
		const { from, to, pct } = this.span(d);
		const ticks = el(
			'div',
			'ticks',
			[0, 0.25, 0.5, 0.75, 1].map((f) => {
				const t = h('span', '', clock(from + f * (to - from)));
				t.style.left = `${f * 100}%`;
				return t;
			})
		);
		const stepBars = (track) => {
			d.steps.forEach((s, i) => {
				const next = d.steps[i + 1]?.at ?? to;
				const b = h('span', `stepbar${i % 2 ? ' alt' : ''}`);
				b.style.left = `${pct(s.at)}%`;
				b.style.width = `${Math.max(0.6, pct(next) - pct(s.at))}%`;
				b.title = `${clock(s.at)} ${s.state}: ${s.label}`;
				track.append(b);
			});
		};
		// Chips are packed into rows so none hides another: each takes the first row with room.
		const trackPx = Math.max(240, (this.clientWidth || 760) - 190);
		const lanes = d.agents
			.filter((a) => a.id === 'main' || a.uses)
			.map((a) => {
				const track = h('div', 'track');
				if (a.id === 'main') stepBars(track);
				const rows = [];
				d.uses
					.map((u, i) => ({ u, i }))
					.filter(({ u }) => u.agent === a.id)
					.forEach(({ u, i }) => {
						const short = u.skill.includes(':') ? u.skill.slice(u.skill.indexOf(':') + 1) : u.skill;
						const w = short.length * 6.2 + 14;
						const x = Math.min(
							Math.max(0, (pct(u.at) / 100) * trackPx - w / 2),
							Math.max(0, trackPx - w)
						);
						let row = rows.findIndex((end) => end <= x - 4);
						if (row === -1) {
							rows.push(0);
							row = rows.length - 1;
						}
						rows[row] = x + w;
						const c = h('span', `schip${u.via === 'read' ? ' inferred' : ''}`, short);
						c.style.left = `${(x / trackPx) * 100}%`;
						c.style.top = `${row * 1.2}rem`;
						c.title = `${u.skill} · ${clock(u.at)} · ${VIA[u.via][1].toLowerCase()} (${VIA[u.via][2]})`;
						c.dataset.hl = String(i);
						c.addEventListener('click', () => this.highlight(String(i)));
						track.append(c);
					});
				track.style.height = `${Math.max(1, rows.length) * 1.2 + 1}rem`;
				return el(
					'div',
					`lane${a.id === 'main' ? '' : ' sub'}`,
					el(
						'div',
						'who',
						h('b', '', a.label),
						h(
							'span',
							'',
							a.description ??
								(a.id === 'main'
									? `${plural(a.uses, 'use')} · steps from its status`
									: plural(a.uses, 'use'))
						)
					),
					track
				);
			});
		return el('div', 'lanes', el('div', 'axis', h('span'), ticks), lanes);
	}

	lanesList(d) {
		return el(
			'div',
			'lanes-list',
			d.agents
				.filter((a) => a.id === 'main' || a.uses)
				.map((a) => {
					const mine = d.uses.filter((u) => u.agent === a.id);
					return el(
						'div',
						'',
						h('b', '', a.label),
						' ',
						h('span', 'xs muted', a.description ?? ''),
						el(
							'div',
							'avail',
							mine.length
								? mine.map((u) => {
										const c = h('span', 'a u', `${u.skill} · ${clock(u.at)}`);
										if (u.via === 'read') c.style.borderStyle = 'dashed';
										return c;
									})
								: h('span', 'xs muted', 'no skills')
						)
					);
				})
		);
	}

	steps(d, skillLink) {
		const agentName = (id) => d.agents.find((a) => a.id === id)?.label ?? id;
		const groups = new Map();
		d.uses.forEach((u, i) => {
			const k = u.step;
			if (!groups.has(k)) groups.set(k, []);
			groups.get(k).push({ u, i });
		});
		return el(
			'div',
			'',
			[...groups.entries()]
				.sort((a, b) => a[0] - b[0])
				.map(([k, rows]) => {
					const s = d.steps[k];
					return el(
						'div',
						'step',
						el(
							'div',
							'step-head',
							h('span', 't', s ? clock(s.at) : d.start ? clock(d.start) : ''),
							h('span', 'st', s ? s.state : 'start'),
							h('span', 'grow', s ? s.label : 'Before its first status line')
						),
						rows.map(({ u, i }) => {
							const v = VIA[u.via];
							const r = el(
								'div',
								'use-row',
								h('span', 't', clock(u.at)),
								el(
									'span',
									'',
									skillLink(u.skill),
									h('span', 'muted small', ` · ${agentName(u.agent)}`),
									!u.given ? [' ', h('span', 'flag gold', 'Not given')] : null
								),
								el('span', 'how', h('span', v[0], v[1]), ` · ${v[2]}`)
							);
							r.dataset.hl = String(i);
							r.addEventListener('click', (e) => {
								if (e.target.closest('a')) return;
								this.highlight(String(i));
							});
							return r;
						})
					);
				})
		);
	}
}

if (!customElements.get('skills-page')) customElements.define('skills-page', SkillsPage);
if (!customElements.get('skills-task')) customElements.define('skills-task', SkillsTask);
