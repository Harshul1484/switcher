// The one status tag an account shows, by priority. Shared by the cards, tray popup, quick switcher and Linux menu (Node and browser).
(function (root) {
  const SOON = 30 * 60e3; // "Resets soon" window
  // A window whose reset has passed is empty again, even if the last reading still says otherwise.
  const used = (w, now) => (!w ? 0 : w.resetsAt && Date.parse(w.resetsAt) <= now ? 0 : w.pct);
  const live = (w, now) => !!w?.resetsAt && Date.parse(w.resetsAt) > now;
  const span = (iso, now) => {
    const m = Math.max(1, Math.round((Date.parse(iso) - now) / 60e3));
    if (m < 60) return `${m}m`;
    if (m < 1440) return m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m / 60}h`;
    return `${Math.round(m / 1440)}d`;
  };

  // kind: bad (red), warn (amber), best (coral outline), info (plain). Returns null when nothing is worth saying.
  // Priority: Expired, sign-in expiring, used up, almost out, Most left, Resets soon, Fresh, Session running, Pinned.
  // An active account only gets the urgent ones (bad, warn), next to its Active badge.
  function statusTag({ usage, error, active, best, managed, pinned, expiresAt, now = Date.now() } = {}) {
    const tag = (kind, text) => (active && kind !== 'bad' && kind !== 'warn' ? null : { kind, text });
    if (error === 'Expired') return tag('bad', 'Expired');
    if (expiresAt > now && expiresAt - now <= 3 * 864e5) return tag('warn', `Sign-in expires in ${span(new Date(expiresAt).toISOString(), now)}`);
    const s = usage?.session, w = usage?.week, ps = used(s, now), pw = used(w, now);
    if (usage) {
      // Say which window it is. A full week blocks even after the session resets, so it wins when both are full.
      if (ps >= 100 || pw >= 100) {
        const week = pw >= 100, x = week ? w : s;
        return tag('bad', `${week ? 'Weekly' : 'Session'} used up${x.resetsAt ? ` · ${span(x.resetsAt, now)}` : ''}`);
      }
      if (Math.max(ps, pw) >= 80) return tag('warn', `${pw >= ps ? 'Weekly' : 'Session'} almost out`);
    }
    if (best && !active) return tag('best', 'Most left');
    if (usage) {
      const soon = [s, w].filter((x) => live(x, now) && Date.parse(x.resetsAt) - now <= SOON).map((x) => x.resetsAt).sort()[0];
      if (soon) return tag('info', `Resets in ${span(soon, now)}`);
      if (Math.round(ps) === 0 && Math.round(pw) === 0) return tag('info', 'Fresh');
      if (managed && live(s, now)) return tag('info', 'Session running');
    }
    return pinned ? tag('info', 'Pinned') : null;
  }

  if (typeof module !== 'undefined') module.exports = { statusTag };
  else root.statusTag = statusTag;
})(this);
