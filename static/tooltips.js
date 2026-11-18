/*
 * Weather Underground-style chart interactions.
 *
 * The helper uses a transparent canvas above the chart canvas, so it does not
 * need to know how the chart itself was drawn. Multiple attached charts can
 * share one group and will track the same nearest hourly point.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.WUChartTooltips = api;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  const DEFAULT_COLORS = ['#e04444', '#ad5bb8', '#6ca653', '#4faee4', '#b0b94f', '#c8c8c8', '#f4f4f4', '#3d78d4'];

  function finite(value) {
    return Number.isFinite(Number(value));
  }

  function formatNumber(value, series) {
    if (!finite(value)) return '—';
    const decimals = Number.isInteger(series && series.decimals) ? series.decimals : 1;
    return `${Number(value).toFixed(decimals)}${(series && series.unit) || ''}`;
  }

  function contrastColor(color) {
    const match = String(color || '').match(/^#([0-9a-f]{6})$/i);
    if (!match) return '#fff';
    const rgb = [0, 2, 4].map(offset => parseInt(match[1].slice(offset, offset + 2), 16) / 255);
    const linear = rgb.map(value => value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2] > 0.55 ? '#111416' : '#fff';
  }

  function formatTimestamp(value, formatter) {
    if (typeof formatter === 'function') return formatter(value);
    return new Date(value).toLocaleString([], {
      weekday: 'short', month: 'short', day: 'numeric',
      hour: 'numeric', minute: '2-digit'
    });
  }

  function nearestIndex(times, target) {
    let low = 0;
    let high = times.length - 1;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (times[middle] < target) low = middle + 1;
      else high = middle;
    }
    if (low === 0) return 0;
    const before = Math.abs(times[low - 1] - target);
    const after = Math.abs(times[low] - target);
    return before <= after ? low - 1 : low;
  }

  // Keep value badges readable when two series converge.  The natural line
  // positions remain the preferred positions; only colliding badges are
  // displaced, and the sort is recalculated on every cursor move so badges
  // can change order when their lines cross.
  function separateRows(rows, height) {
    if (rows.length < 2) return rows.map(row => row.y);
    const edge = 10;
    const badgeHeight = 38;
    const gap = 4;
    const minGap = badgeHeight + gap;
    const top = edge + badgeHeight / 2;
    const bottom = Math.max(top, height - edge - badgeHeight / 2);
    const ordered = rows.map((row, index) => ({row, index}))
      .sort((a, b) => a.row.y - b.row.y || a.index - b.index);
    const positions = new Array(rows.length);

    ordered.forEach((entry, position) => {
      const previous = position ? positions[ordered[position - 1].index] : -Infinity;
      positions[entry.index] = Math.max(top, entry.row.y, previous + minGap);
    });

    const overflow = positions[ordered[ordered.length - 1].index] - bottom;
    if (overflow > 0) {
      for (let position = ordered.length - 1; position >= 0; position -= 1) {
        const entry = ordered[position];
        const next = position < ordered.length - 1 ? positions[ordered[position + 1].index] : Infinity;
        positions[entry.index] = Math.min(positions[entry.index] - overflow, next - minGap, bottom);
      }
    }
    return positions;
  }

  function ensureOverlay(canvas) {
    const parent = canvas.parentElement;
    if (!parent) throw new Error('Chart canvas must have a parent element');
    if (getComputedStyle(parent).position === 'static') parent.style.position = 'relative';
    // Keep chart data, the hover line, and HTML tooltip badges in deterministic
    // layers across browsers.
    parent.style.isolation = 'isolate';
    canvas.style.position = 'relative';
    canvas.style.zIndex = '1';

    let overlay = parent.querySelector('[data-wu-tooltip-overlay]');
    if (!overlay) {
      overlay = document.createElement('canvas');
      overlay.dataset.wuTooltipOverlay = 'true';
      overlay.setAttribute('aria-hidden', 'true');
      Object.assign(overlay.style, {
        position: 'absolute', left: '0', top: '0', width: '100%', height: '100%',
        // This layer is the stable hover surface.  The tooltip itself remains
        // pointer-transparent and is explicitly stacked above this canvas.
        pointerEvents: 'auto', zIndex: '2'
      });
      parent.appendChild(overlay);
    }
    return overlay;
  }

  function createTooltipElement(canvas, supplied) {
    if (supplied) {
      // The overlay canvas is appended after the supplied tooltip and sits
      // above it.  Keep the HTML tooltip above that drawing layer explicitly.
      supplied.style.zIndex = '3';
      supplied.setAttribute('role', 'status');
      return supplied;
    }
    const parent = canvas.parentElement;
    let tooltip = parent && parent.querySelector('[data-wu-tooltip]');
    if (!tooltip && parent) {
      tooltip = document.createElement('div');
      tooltip.dataset.wuTooltip = 'true';
      tooltip.setAttribute('role', 'status');
      Object.assign(tooltip.style, {
        position: 'absolute', pointerEvents: 'none', display: 'none', zIndex: '3',
        whiteSpace: 'nowrap'
      });
      parent.appendChild(tooltip);
    }
    return tooltip;
  }

  function ensureCrosshair(canvas) {
    const parent = canvas.parentElement;
    let crosshair = parent && parent.querySelector('[data-wu-tooltip-crosshair]');
    if (!crosshair && parent) {
      crosshair = document.createElement('div');
      crosshair.dataset.wuTooltipCrosshair = 'true';
      Object.assign(crosshair.style, {
        position: 'absolute', top: '0', bottom: '0', left: '0', width: '2px',
        background: '#56616a', pointerEvents: 'none', display: 'none', zIndex: '2',
        transform: 'translateX(-1px)'
      });
      parent.appendChild(crosshair);
    }
    return crosshair;
  }

  function createSynchronizedTooltips(options) {
    const settings = options || {};
    const charts = new Set();
    let sharedIndex = null;

    function redrawAll() {
      charts.forEach(chart => chart.draw(sharedIndex));
    }

    function setIndex(index, source) {
      sharedIndex = index;
      charts.forEach(chart => chart.setTooltipIndex(index, source));
    }

    return {
      attach(chartOptions) {
        const chart = attachTooltip(Object.assign({}, settings, chartOptions, {
          group: { add: chart => charts.add(chart), remove: chart => charts.delete(chart), setIndex }
        }));
        charts.add(chart);
        if (sharedIndex !== null) chart.setTooltipIndex(sharedIndex);
        return chart;
      },
      clear() {
        charts.forEach(chart => chart.destroy());
        charts.clear();
        sharedIndex = null;
      },
      redraw: redrawAll,
      // Public entry point for the page-level hover bridge.  Keeping this
      // small API lets the dashboard bind one reliable event surface without
      // duplicating tooltip rendering or synchronization logic.
      setIndex
    };
  }

  function attachTooltip(options) {
    const settings = options || {};
    const canvas = settings.canvas;
    if (!(canvas instanceof HTMLCanvasElement)) throw new TypeError('canvas is required');

    const hourly = settings.hourly || {};
    const rawTimes = hourly.time || settings.times || [];
    const times = rawTimes.map(value => {
      if (typeof SolarChart !== 'undefined' && typeof SolarChart.toEpoch === 'function') return SolarChart.toEpoch(value, settings.plotTimeZone);
      return new Date(value).getTime();
    }).filter(Number.isFinite);
    const series = settings.series || [];
    if (!times.length) throw new Error('at least one hourly timestamp is required');

    const overlay = ensureOverlay(canvas);
    const tooltip = createTooltipElement(canvas, settings.tooltip);
    const crosshair = ensureCrosshair(canvas);
    const context = overlay.getContext('2d');
    const group = settings.group;
    let currentIndex = null;
    let destroyed = false;

    function timestampRatio(timestamp) {
      const start = Number.isFinite(settings.plotStart) ? settings.plotStart : times[0];
      const end = Number.isFinite(settings.plotEnd) ? settings.plotEnd : times[times.length - 1];
      if (!(end > start)) return 0;
      return Math.max(0, Math.min(1, (timestamp - start) / (end - start)));
    }

    function sizeOverlay() {
      const rect = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      overlay.width = Math.max(1, Math.round(rect.width * dpr));
      overlay.height = Math.max(1, Math.round(rect.height * dpr));
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      return { width: rect.width, height: rect.height };
    }

    function draw(index, source) {
      if (destroyed) return;
      const { width, height } = sizeOverlay();
      context.clearRect(0, 0, width, height);
      if (index === null || index < 0 || index >= times.length) {
        if (crosshair) crosshair.style.display = 'none';
        return;
      }
      const plotLeft = settings.plotLeft || 0;
      const plotWidth = width - plotLeft - (settings.plotRight || 0);
      const plotTop = settings.plotTop || 0;
      const plotBottom = settings.plotBottom || 0;
      const plotHeight = Math.max(1, height - plotTop - plotBottom);
      const canvasRect = canvas.getBoundingClientRect();
      const indexedX = times.length === 1 ? plotLeft + plotWidth / 2 : plotLeft + timestampRatio(times[index]) * plotWidth;
      // Keep the crosshair under the actual pointer. Values remain snapped to
      // the nearest hourly sample, but the guide must follow the cursor pixel.
      const pointerX = source && source.clientX !== undefined ? source.clientX - canvasRect.left : indexedX;
      const x = Math.max(plotLeft, Math.min(plotLeft + plotWidth, pointerX));
      if (crosshair) {
        crosshair.style.left = `${x}px`;
        crosshair.style.display = 'block';
      }
    }

    function setTooltipIndex(index, source) {
      currentIndex = index;
      draw(index, source);
      if (!tooltip || index === null || index < 0 || index >= times.length) {
        if (tooltip) tooltip.style.display = 'none';
        return;
      }
      const { width, height } = sizeOverlay();
      const plotLeft = settings.plotLeft || 0;
      const plotWidth = width - plotLeft - (settings.plotRight || 0);
      const plotTop = settings.plotTop || 0;
      const plotBottom = settings.plotBottom || 0;
      const plotHeight = Math.max(1, height - plotTop - plotBottom);
      const canvasRect = canvas.getBoundingClientRect();
      const indexedX = times.length === 1 ? plotLeft + plotWidth / 2 : plotLeft + timestampRatio(times[index]) * plotWidth;
      const pointerX = source && source.clientX !== undefined ? source.clientX - canvasRect.left : indexedX;
      const x = Math.max(plotLeft, Math.min(plotLeft + plotWidth, pointerX));
      const min = Number(settings.plotMin);
      const max = Number(settings.plotMax);
      const range = Number.isFinite(min) && Number.isFinite(max) && max > min ? max - min : 1;
      const rowData = series.map((item, position) => {
        const color = item.color || DEFAULT_COLORS[position % DEFAULT_COLORS.length];
        let value = formatNumber(item.values && item.values[index], item);
        if (typeof item.formatValue === 'function') value = item.formatValue(item.values && item.values[index], index);
        const numeric = Number(item.values && item.values[index]);
        const y = Number.isFinite(numeric) ? Math.max(plotTop, Math.min(height - plotBottom, plotTop + plotHeight - ((numeric - min) / range) * plotHeight)) : plotTop + plotHeight / 2;
        return {color, value, y};
      });
      const rowPositions = separateRows(rowData, height);
      const rows = rowData.map((row, position) => `<div class="wu-tooltip-value" style="background:${row.color};color:${contrastColor(row.color)};left:${x}px;top:${rowPositions[position]}px;transform:translate(-50%,-50%)">${row.value}</div>`).join('');
      // When a badge reaches the top of the plot, move the timestamp into
      // the space above the graph so it remains readable and out of the way.
      const badgeHeight = 38;
      const highestBadgeTop = rowPositions.length
        ? Math.min(...rowPositions) - badgeHeight / 2
        : height;
      const headerTop = Math.min(8, highestBadgeTop - 54);
      const stamp = new Date(times[index]);
      tooltip.innerHTML = `<div class="wu-tooltip-time" style="left:${x}px;top:${headerTop}px;transform:translateX(-50%)">${formatTimestamp(times[index], settings.formatTimestamp)}</div><div class="wu-tooltip-date" style="left:${x}px;top:${headerTop + 26}px;transform:translateX(-50%)">${stamp.toLocaleDateString([], {weekday:'short', month:'numeric', day:'numeric'})}</div>${rows}`;
      // Inline important avoids a page/extension rule hiding the live tip
      // after a refresh while preserving the normal hidden state on leave.
      tooltip.style.setProperty('display', 'block', 'important');
      tooltip.style.left = '0px';
      tooltip.style.top = '0px';
    }

    function move(event) {
      const rect = canvas.getBoundingClientRect();
      const plotLeft = settings.plotLeft || 0;
      const plotWidth = rect.width - plotLeft - (settings.plotRight || 0);
      const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left - plotLeft) / plotWidth));
      const plotStart = Number.isFinite(settings.plotStart) ? settings.plotStart : times[0];
      const plotEnd = Number.isFinite(settings.plotEnd) ? settings.plotEnd : times[times.length - 1];
      const target = plotStart + ratio * (plotEnd - plotStart);
      const index = nearestIndex(times, target);
      if (group && typeof group.setIndex === 'function') group.setIndex(index, event);
      else setTooltipIndex(index, event);
    }

    function leave(event) {
      // Some browsers emit a leave while retargeting pointer input from the
      // canvas to its wrapper/overlay.  Do not clear a live hover in that
      // case; only clear when the pointer really exits the chart wrapper.
      if (event && event.relatedTarget && eventTarget.contains(event.relatedTarget)) return;
      if (group && typeof group.setIndex === 'function') group.setIndex(null);
      else setTooltipIndex(null);
    }

    function captureMove(event) {
      const rect = eventTarget.getBoundingClientRect();
      if (event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom) move(event);
    }

    function resize() { draw(currentIndex); }
    // Listen on the wrapper as well as the canvas.  The tooltip overlay is
    // intentionally pointer-transparent, but wrapper listeners keep hover
    // working across browsers that retarget pointer input around canvases.
    const eventTarget = canvas.parentElement || canvas;
    eventTarget.style.touchAction = 'none';
    canvas.style.pointerEvents = 'auto';
    overlay.style.pointerEvents = 'auto';
    canvas.addEventListener('mousemove', move);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('click', move);
    eventTarget.addEventListener('mousemove', move, true);
    eventTarget.addEventListener('mouseleave', leave);
    eventTarget.addEventListener('pointermove', move, true);
    eventTarget.addEventListener('pointerleave', leave);
    eventTarget.addEventListener('click', move);
    overlay.addEventListener('mousemove', move, true);
    overlay.addEventListener('pointermove', move, true);
    overlay.addEventListener('mouseover', move);
    overlay.addEventListener('pointerover', move);
    overlay.addEventListener('mouseenter', move);
    overlay.addEventListener('mouseleave', leave);
    overlay.addEventListener('pointerleave', leave);
    overlay.addEventListener('click', move);
    // Capture at both document and window level.  This keeps the interaction
    // working when a canvas is composited beneath another transparent layer
    // or when the browser retargets a pointer event during scrolling.
    document.addEventListener('mousemove', captureMove, true);
    document.addEventListener('pointermove', captureMove, true);
    document.addEventListener('pointerdown', captureMove, true);
    window.addEventListener('mousemove', captureMove, true);
    window.addEventListener('pointermove', captureMove, true);
    window.addEventListener('pointerdown', captureMove, true);
    window.addEventListener('resize', resize);
    const api = {
      canvas, overlay, tooltip, series, times,
      draw, setTooltipIndex,
      destroy() {
        if (destroyed) return;
        destroyed = true;
        eventTarget.removeEventListener('mousemove', move, true);
        eventTarget.removeEventListener('mouseleave', leave);
        eventTarget.removeEventListener('pointermove', move, true);
        eventTarget.removeEventListener('pointerleave', leave);
        eventTarget.removeEventListener('click', move);
        overlay.removeEventListener('mousemove', move, true);
        overlay.removeEventListener('pointermove', move, true);
        overlay.removeEventListener('mouseover', move);
        overlay.removeEventListener('pointerover', move);
        overlay.removeEventListener('mouseenter', move);
        overlay.removeEventListener('mouseleave', leave);
        overlay.removeEventListener('pointerleave', leave);
        overlay.removeEventListener('click', move);
        canvas.removeEventListener('mousemove', move);
        canvas.removeEventListener('pointermove', move);
        canvas.removeEventListener('click', move);
        document.removeEventListener('mousemove', captureMove, true);
        document.removeEventListener('pointermove', captureMove, true);
        document.removeEventListener('pointerdown', captureMove, true);
        window.removeEventListener('mousemove', captureMove, true);
        window.removeEventListener('pointermove', captureMove, true);
        window.removeEventListener('pointerdown', captureMove, true);
        window.removeEventListener('resize', resize);
        overlay.remove();
        if (crosshair) crosshair.remove();
        if (tooltip && tooltip.dataset.wuTooltip === 'true') tooltip.remove();
      }
    };
    if (group && typeof group.add === 'function') group.add(api);
    return api;
  }

  return { attachTooltip, createSynchronizedTooltips };
}));
