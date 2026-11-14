/*
 * Solar geometry helpers for the forecast charts.
 *
 * The functions in this file deliberately work in epoch milliseconds rather
 * than by adding 24 hours to a calendar date.  That keeps the chart aligned
 * when the forecast crosses a daylight-saving transition.  Open-Meteo's
 * timezone-aware values normally include an offset; values without an offset
 * may be interpreted with the supplied IANA timezone through the Intl API.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.SolarChart = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const HOUR = 60 * 60 * 1000;

  function hasOffset(value) {
    return typeof value === 'string' && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value);
  }

  function partsInZone(date, timeZone) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(date);
    return Object.fromEntries(parts.filter(p => p.type !== 'literal').map(p => [p.type, Number(p.value)]));
  }

  // Resolve a local wall-clock timestamp in an IANA zone without assuming
  // that every civil day is exactly 24 hours long.
  function parseLocalTimestamp(value, timeZone) {
    const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?$/);
    if (!match || !timeZone) return NaN;
    const [, y, mo, d, hh = '00', mm = '00', ss = '00'] = match;
    const wanted = {year: +y, month: +mo, day: +d, hour: +hh, minute: +mm, second: +ss};
    let guess = Date.UTC(wanted.year, wanted.month - 1, wanted.day, wanted.hour, wanted.minute, wanted.second);
    // Two iterations are enough for normal timezone offset changes.  The
    // final comparison also handles a DST gap/fold deterministically.
    for (let i = 0; i < 3; i++) {
      const actual = partsInZone(new Date(guess), timeZone);
      const asUtc = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute, actual.second);
      const targetUtc = Date.UTC(wanted.year, wanted.month - 1, wanted.day, wanted.hour, wanted.minute, wanted.second);
      guess += targetUtc - asUtc;
    }
    return guess;
  }

  function toEpoch(value, timeZone) {
    if (value instanceof Date) return value.getTime();
    if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
    if (value == null) return NaN;
    const text = String(value);
    if (hasOffset(text)) {
      const parsed = Date.parse(text);
      return Number.isFinite(parsed) ? parsed : NaN;
    }
    const local = parseLocalTimestamp(text, timeZone);
    if (Number.isFinite(local)) return local;
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? parsed : NaN;
  }

  function finiteTimes(values, timeZone) {
    return (values || []).map(value => toEpoch(value, timeZone)).filter(Number.isFinite);
  }

  function axisBounds(hourlyTimes, options) {
    const times = finiteTimes(hourlyTimes, options && options.timeZone);
    if (!times.length) throw new Error('At least one hourly timestamp is required');
    return {times, start: options && Number.isFinite(options.start) ? options.start : times[0], end: options && Number.isFinite(options.end) ? options.end : times[times.length - 1]};
  }

  // Returns a normalized 0..1 position on the actual hourly time axis.
  function timestampToAxis(timestamp, hourlyTimes, options) {
    const opts = options || {};
    const epoch = toEpoch(timestamp, opts.timeZone);
    const bounds = axisBounds(hourlyTimes, opts);
    if (!Number.isFinite(epoch)) return NaN;
    if (bounds.end === bounds.start) return 0;
    return (epoch - bounds.start) / (bounds.end - bounds.start);
  }

  function timestampToX(timestamp, hourlyTimes, widthOrOptions, maybeOptions) {
    const options = typeof widthOrOptions === 'object' ? widthOrOptions : Object.assign({}, maybeOptions, {width: widthOrOptions});
    const width = Number.isFinite(options.width) ? options.width : 1;
    const left = Number.isFinite(options.left) ? options.left : 0;
    return left + timestampToAxis(timestamp, hourlyTimes, options) * width;
  }

  function eventList(daily, options) {
    const rise = daily && (daily.sunrise || daily.sunrises || []);
    const set = daily && (daily.sunset || daily.sunsets || []);
    const count = Math.max(rise.length, set.length);
    const events = [];
    for (let i = 0; i < count; i++) {
      const sunrise = toEpoch(rise[i], options && options.timeZone);
      const sunset = toEpoch(set[i], options && options.timeZone);
      if (Number.isFinite(sunrise)) events.push({type: 'sunrise', day: i, timestamp: sunrise});
      if (Number.isFinite(sunset)) events.push({type: 'sunset', day: i, timestamp: sunset});
    }
    return events.sort((a, b) => a.timestamp - b.timestamp);
  }

  // Maps each supplied sunrise/sunset to the same x-axis used by hourly data.
  function mapSolarEventsToHourlyAxis(daily, hourlyTimes, options) {
    const opts = options || {};
    return eventList(daily, opts).map(event => Object.assign({}, event, {
      position: timestampToAxis(event.timestamp, hourlyTimes, opts),
      x: timestampToX(event.timestamp, hourlyTimes, opts)
    }));
  }

  // Produces complete, non-overlapping bands.  The first and last bands are
  // clipped to the chart extent, so every chart receives identical boundaries.
  function generateDayNightBands(daily, hourlyTimes, options) {
    const opts = options || {};
    const bounds = axisBounds(hourlyTimes, opts);
    const events = eventList(daily, opts).filter(e => e.timestamp > bounds.start && e.timestamp < bounds.end);
    const points = [{timestamp: bounds.start, type: 'start'}].concat(events, [{timestamp: bounds.end, type: 'end'}]);
    let isDay = events.length ? events[0].type === 'sunset' : false;
    const bands = [];
    for (let i = 0; i < points.length - 1; i++) {
      const start = points[i].timestamp;
      const end = points[i + 1].timestamp;
      if (end <= start) continue;
      bands.push({
        type: isDay ? 'day' : 'night',
        start, end,
        startPosition: (start - bounds.start) / (bounds.end - bounds.start),
        endPosition: (end - bounds.start) / (bounds.end - bounds.start),
        startX: (start - bounds.start) / (bounds.end - bounds.start) * (opts.width || 1) + (opts.left || 0),
        endX: (end - bounds.start) / (bounds.end - bounds.start) * (opts.width || 1) + (opts.left || 0)
      });
      isDay = !isDay;
    }
    return bands;
  }

  return {HOUR, toEpoch, timestampToAxis, timestampToX, mapSolarEventsToHourlyAxis, generateDayNightBands};
});
