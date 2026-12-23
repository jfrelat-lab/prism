// posix-tz.js -- the TZ variable in POSIX's form: std offset [dst [offset] [,start[/time],end[/time]]].
//
// The offset is hours WEST of UTC, the opposite of what is written on clocks. Rules are Mm.w.d, Jn or n; none given
// with a dst name means the United States' since 2007, as glibc without zoneinfo's posixrules file. Anything else (a
// zoneinfo name, whose file no program here has) is UTC under the name's first letters, as glibc without the file.

const NAME = '(?:([A-Za-z]{3,})|<([A-Za-z0-9+-]{3,})>)', TIME = '([+-]?\\d{1,3})(?::(\\d{1,2})(?::(\\d{1,2}))?)?';
const HEAD = new RegExp(`^${NAME}${TIME}(?:${NAME}(?:${TIME})?)?(.*)$`);
const RULE = /^(?:M(\d+)\.(\d)\.(\d)|(J?)(\d+))(?:\/(.+))?$/, CLOCK = new RegExp(`^${TIME}$`);
const seconds = (h, m = 0, s = 0) => (Math.abs(+h) * 3600 + +(m ?? 0) * 60 + +(s ?? 0)) * (/^-/.test(h) ? -1 : 1);

/** A rule as year -> seconds from the epoch, by the wall clock. */
function rule(text) {
  const r = RULE.exec(text), t = r && (r[6] ? CLOCK.exec(r[6]) : ['', '2']);
  if (!t) return null;
  const at = seconds(t[1], t[2], t[3]);
  return (year) => {
    let day;
    if (r[1]) {
      const first = Date.UTC(year, r[1] - 1, 1) / 864e5, length = Date.UTC(year, r[1], 1) / 864e5 - first;
      let d = ((+r[3] - new Date(first * 864e5).getUTCDay() + 7) % 7) + 7 * (r[2] - 1);
      while (d >= length) d -= 7;                                       // week 5 is the last one
      day = first + d;
    } else {
      const leap = new Date(Date.UTC(year, 1, 29)).getUTCMonth() === 1;
      day = Date.UTC(year, 0, 1) / 864e5 + (r[4] ? r[5] - 1 + (leap && r[5] > 59 ? 1 : 0) : +r[5]);   // Jn never counts February 29th
    }
    return day * 86400 + at;
  };
}

const parsed = new Map();
function parse(text) {
  const m = HEAD.exec(text.replace(/^:/, ''));
  if (!m) { const n = /^:?([A-Za-z]{3,})/.exec(text); return { std: { off: 0, dst: false, name: n ? n[1] : 'UTC' } }; }
  const std = { off: -seconds(m[3], m[4], m[5]), dst: false, name: m[1] ?? m[2] };
  const dstName = m[6] ?? m[7];
  if (!dstName) return { std };
  const dst = { off: m[8] === undefined ? std.off + 3600 : -seconds(m[8], m[9], m[10]), dst: true, name: dstName };
  const [start, end] = (m[11] || ',M3.2.0,M11.1.0').slice(1).split(',').map(rule);
  return start && end ? { std, dst, start, end } : { std };
}

/** What `tz` says at `secs`, seconds from the epoch: { off: seconds east of UTC, dst, name }. */
export function zoneAt(tz, secs) {
  let z = parsed.get(tz);
  if (!z) parsed.set(tz, z = parse(tz));
  if (!z.dst) return z.std;
  const year = new Date((secs + z.std.off) * 1000).getUTCFullYear();
  const from = z.start(year) - z.std.off, to = z.end(year) - z.dst.off;
  return (from < to ? secs >= from && secs < to : secs >= from || secs < to) ? z.dst : z.std;
}

/** Its name for a tm_isdst, strftime's %Z. */
export const tzName = (tz, isDst) => { zoneAt(tz, 0); const z = parsed.get(tz); return (isDst && z.dst ? z.dst : z.std).name; };
