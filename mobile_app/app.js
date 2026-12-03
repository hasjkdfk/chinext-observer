(() => {
  "use strict";

  const DATA_URL = "./data/app-data.json";
  const SVG_NS = "http://www.w3.org/2000/svg";
  const AUTO_CHECK_MS = 10 * 60 * 1000;
  const numberFormat = new Intl.NumberFormat("zh-CN", {
    maximumFractionDigits: 2
  });
  const dateTimeFormat = new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });

  const elements = {
    refreshButton: document.getElementById("refreshButton"),
    syncStrip: document.getElementById("syncStrip"),
    syncText: document.getElementById("syncText"),
    statusDot: document.getElementById("statusDot"),
    indexValue: document.getElementById("indexValue"),
    indexDate: document.getElementById("indexDate"),
    percentileValue: document.getElementById("percentileValue"),
    percentileMarker: document.getElementById("percentileMarker"),
    scoreValue: document.getElementById("scoreValue"),
    percentileState: document.getElementById("percentileState"),
    peValue: document.getElementById("peValue"),
    pbValue: document.getElementById("pbValue"),
    spreadValue: document.getElementById("spreadValue"),
    bondValue: document.getElementById("bondValue"),
    maValue: document.getElementById("maValue"),
    diValue: document.getElementById("diValue"),
    asOfValue: document.getElementById("asOfValue"),
    scoreChip: document.getElementById("scoreChip"),
    zSpreadValue: document.getElementById("zSpreadValue"),
    zPbValue: document.getElementById("zPbValue"),
    zDiValue: document.getElementById("zDiValue"),
    zSpreadBar: document.getElementById("zSpreadBar"),
    zPbBar: document.getElementById("zPbBar"),
    zDiBar: document.getElementById("zDiBar"),
    sourceCount: document.getElementById("sourceCount"),
    sourceList: document.getElementById("sourceList"),
    errorBanner: document.getElementById("errorBanner"),
    buildStamp: document.getElementById("buildStamp"),
    chartWrap: document.getElementById("chartWrap"),
    chart: document.getElementById("marketChart"),
    chartTooltip: document.getElementById("chartTooltip"),
    chartLegend: document.getElementById("chartLegend"),
    chartRange: document.getElementById("chartRange"),
    chartAnnouncement: document.getElementById("chartAnnouncement"),
    modeButtons: [...document.querySelectorAll("[data-mode]")]
  };

  const state = {
    data: null,
    mode: "overlay",
    chartGeometry: null,
    refreshing: false,
    refreshTimer: null
  };

  const svgNode = (name, attributes = {}, text = "") => {
    const node = document.createElementNS(SVG_NS, name);
    Object.entries(attributes).forEach(([key, value]) => {
      node.setAttribute(key, String(value));
    });
    if (text !== "") node.textContent = text;
    return node;
  };

  const setText = (element, value) => {
    element.textContent = value;
  };

  const dayValue = (value) => Date.parse(`${value}T00:00:00+08:00`);

  const percentageLabel = (value) => {
    if (value >= 90) return "吸引力高位";
    if (value <= 10) return "吸引力低位";
    if (value >= 50) return "中性偏上";
    return "中性偏下";
  };

  const statusLabel = {
    live: "在线更新",
    fallback: "使用缓存",
    base: "内置快照"
  };

  function handleError(error) {
    console.error(error);
    elements.errorBanner.hidden = false;
    elements.errorBanner.textContent =
      `数据读取失败：${error instanceof Error ? error.message : String(error)}`;
    elements.syncText.textContent = "未能读取数据，请检查网络后重试";
    elements.statusDot.className = "status-dot warning";
  }

  function render(data) {
    state.data = data;
    const current = data.current;
    elements.errorBanner.hidden = true;

    setText(elements.indexValue, numberFormat.format(current.index_close));
    setText(elements.indexDate, data.index_price_date);
    setText(elements.percentileValue, `${current.historical_percentile_pct.toFixed(1)}%`);
    setText(elements.scoreValue, current.attractiveness_score.toFixed(2));
    setText(elements.percentileState, percentageLabel(current.historical_percentile_pct));
    elements.percentileMarker.style.left =
      `${Math.max(0, Math.min(100, current.historical_percentile_pct))}%`;

    setText(elements.peValue, current.pe.toFixed(2));
    setText(elements.pbValue, current.pb.toFixed(2));
    setText(elements.spreadValue, current.equity_bond_spread_pp.toFixed(2));
    setText(elements.bondValue, `${current.bond_10y_pct.toFixed(2)}%`);
    setText(elements.maValue, numberFormat.format(current.ma120));
    setText(elements.diValue, `${current.disparity_index_120_pct.toFixed(1)}%`);
    setText(elements.asOfValue, data.as_of);
    setText(elements.scoreChip, current.attractiveness_score.toFixed(2));

    renderFactorBar(
      elements.zSpreadValue,
      elements.zSpreadBar,
      current.z_spread
    );
    renderFactorBar(elements.zPbValue, elements.zPbBar, current.z_pb);
    renderFactorBar(elements.zDiValue, elements.zDiBar, current.z_disparity120);
    renderSources(data.sources);

    const generated = new Date(data.generated_at);
    setText(
      elements.buildStamp,
      `最近校验 ${dateTimeFormat.format(generated)}`
    );
    const warnings = Object.values(data.sources).filter(
      (source) => source.status !== "live"
    );
    if (warnings.length) {
      elements.statusDot.className = "status-dot warning";
      elements.syncText.textContent =
        `数据截至 ${data.as_of}；${warnings.length} 项数据源使用缓存`;
    } else {
      elements.statusDot.className = "status-dot live";
      elements.syncText.textContent =
        `数据截至 ${data.as_of} · 在线数据已校验`;
    }

    setText(
      elements.chartRange,
      `${data.history_start} 至 ${data.as_of}`
    );
    drawChart();
  }

  function renderFactorBar(valueElement, barElement, value) {
    setText(valueElement, value.toFixed(2));
    const center = 50;
    const width = Math.min(50, Math.abs(value) / 5 * 50);
    barElement.style.width = `${width}%`;
    barElement.style.left =
      value >= 0 ? `${center}%` : `${center - width}%`;
    barElement.classList.toggle("negative", value < 0);
  }

  function renderSources(sources) {
    elements.sourceList.textContent = "";
    const values = Object.values(sources);
    setText(elements.sourceCount, `${values.length} 个数据源`);
    values.forEach((source) => {
      const row = document.createElement("div");
      row.className = "source-row";
      const title = document.createElement("b");
      title.textContent = source.name;
      const status = document.createElement("span");
      status.textContent = statusLabel[source.status] || source.status;
      const detail = document.createElement("small");
      const used = source.used_as_of ? `采用至 ${source.used_as_of}` : "日期未知";
      const live = source.live_as_of ? `在线返回至 ${source.live_as_of}` : "未取得在线日期";
      detail.textContent =
        `${source.description} · ${used} · ${live}` +
        (source.error ? ` · ${source.error}` : "");
      row.append(title, status, detail);
      elements.sourceList.appendChild(row);
    });
  }

  function chartDomain() {
    const values = state.data.series.map((row) => row.index_close);
    return {
      min: Math.floor(Math.min(...values) / 500) * 500,
      max: Math.ceil(Math.max(...values) / 500) * 500
    };
  }

  function buildPath(rows, xScale, yScale, accessor) {
    return rows
      .map((row, index) => {
        const command = index ? "L" : "M";
        return `${command}${xScale(dayValue(row.date)).toFixed(2)},` +
          `${yScale(accessor(row)).toFixed(2)}`;
      })
      .join(" ");
  }

  function drawChart() {
    if (!state.data) return;
    const rows = state.data.series;
    const width = Math.max(280, elements.chartWrap.clientWidth);
    const height = width < 520 ? 250 : 290;
    const mode = state.mode;
    const rightMargin = mode === "overlay" ? (width < 520 ? 44 : 52) : 22;
    const margin = {
      top: 12,
      right: rightMargin,
      bottom: 30,
      left: width < 520 ? 52 : 61
    };
    const plotWidth = width - margin.left - margin.right;
    const plotHeight = height - margin.top - margin.bottom;
    const dates = rows.map((row) => dayValue(row.date));
    const dateMin = dates[0];
    const dateMax = dates[dates.length - 1];
    const indexDomain = chartDomain();
    const xScale = (value) =>
      margin.left + (value - dateMin) / (dateMax - dateMin) * plotWidth;
    const yIndex = (value) =>
      margin.top +
      (indexDomain.max - value) /
        (indexDomain.max - indexDomain.min) *
        plotHeight;
    const yPercentile = (value) =>
      margin.top + (100 - value) / 100 * plotHeight;

    state.chartGeometry = {
      rows,
      dates,
      margin,
      plotWidth,
      plotHeight,
      xScale,
      yIndex,
      yPercentile
    };

    elements.chart.setAttribute("viewBox", `0 0 ${width} ${height}`);
    elements.chart.style.height = `${height}px`;
    elements.chart.replaceChildren();
    elements.chart.appendChild(
      svgNode(
        "title",
        { id: "marketChartTitle" },
        "创业板指数与吸引力历史分位走势图"
      )
    );
    elements.chart.appendChild(
      svgNode(
        "desc",
        { id: "marketChartDesc" },
        "可触摸滑动查看从 2020 年以来的创业板指数、吸引力历史百分位和具体日期数值。"
      )
    );

    const bands = svgNode("g", { "pointer-events": "none" });
    if (mode !== "index") {
      bands.appendChild(
        svgNode("rect", {
          x: margin.left,
          y: yPercentile(100),
          width: plotWidth,
          height: yPercentile(90) - yPercentile(100),
          fill: "var(--orange)",
          opacity: "0.07"
        })
      );
      bands.appendChild(
        svgNode("rect", {
          x: margin.left,
          y: yPercentile(10),
          width: plotWidth,
          height: yPercentile(0) - yPercentile(10),
          fill: "var(--green)",
          opacity: "0.06"
        })
      );
    }
    elements.chart.appendChild(bands);

    const grid = svgNode("g", { "pointer-events": "none" });
    [0, 25, 50, 75, 100].forEach((level) => {
      const y =
        mode === "index"
          ? margin.top + (100 - level) / 100 * plotHeight
          : yPercentile(level);
      grid.appendChild(
        svgNode("line", {
          x1: margin.left,
          x2: margin.left + plotWidth,
          y1: y,
          y2: y,
          stroke: "var(--line)",
          "stroke-width": "1"
        })
      );
      const leftValue =
        indexDomain.max -
        level / 100 * (indexDomain.max - indexDomain.min);
      const leftText =
        mode === "percentile"
          ? `${level}%`
          : numberFormat.format(leftValue);
      grid.appendChild(
        svgNode(
          "text",
          {
            x: margin.left - 7,
            y: y + 4,
            "text-anchor": "end",
            fill: "var(--muted)",
            "font-size": "10"
          },
          leftText
        )
      );
      if (mode === "overlay") {
        grid.appendChild(
          svgNode(
            "text",
            {
              x: margin.left + plotWidth + 7,
              y: y + 4,
              "text-anchor": "start",
              fill: "var(--muted)",
              "font-size": "10"
            },
            `${level}%`
          )
        );
      }
    });
    elements.chart.appendChild(grid);

    const startYear = Number(rows[0].date.slice(0, 4));
    const endYear = Number(rows[rows.length - 1].date.slice(0, 4));
    const step = width < 430 ? 2 : 1;
    for (let year = startYear + 1; year <= endYear; year += step) {
      const date = Date.UTC(year, 0, 1);
      const x = xScale(date);
      if (x < margin.left || x > margin.left + plotWidth) continue;
      elements.chart.appendChild(
        svgNode("line", {
          x1: x,
          x2: x,
          y1: margin.top + plotHeight,
          y2: margin.top + plotHeight + 4,
          stroke: "var(--line-strong)",
          "pointer-events": "none"
        })
      );
      elements.chart.appendChild(
        svgNode(
          "text",
          {
            x,
            y: height - 10,
            "text-anchor": "middle",
            fill: "var(--muted)",
            "font-size": "10"
          },
          year
        )
      );
    }

    if (mode !== "percentile") {
      elements.chart.appendChild(
        svgNode("path", {
          d: buildPath(rows, xScale, yIndex, (row) => row.index_close),
          fill: "none",
          stroke: "var(--index)",
          "stroke-width": "2",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
          "pointer-events": "none"
        })
      );
    }
    if (mode !== "index") {
      elements.chart.appendChild(
        svgNode("path", {
          d: buildPath(rows, xScale, yPercentile, (row) => row.percentile),
          fill: "none",
          stroke: "var(--orange)",
          "stroke-width": "2",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
          "pointer-events": "none"
        })
      );
    }

    const latest = rows[rows.length - 1];
    const latestX = xScale(dayValue(latest.date));
    if (mode !== "percentile") {
      elements.chart.appendChild(
        svgNode("circle", {
          cx: latestX,
          cy: yIndex(latest.index_close),
          r: "3.5",
          fill: "var(--index)",
          stroke: "var(--card-solid)",
          "stroke-width": "1.5",
          "pointer-events": "none"
        })
      );
    }
    if (mode !== "index") {
      elements.chart.appendChild(
        svgNode("circle", {
          cx: latestX,
          cy: yPercentile(latest.percentile),
          r: "3.5",
          fill: "var(--orange)",
          stroke: "var(--card-solid)",
          "stroke-width": "1.5",
          "pointer-events": "none"
        })
      );
    }

    const interaction = svgNode("rect", {
      x: margin.left,
      y: margin.top,
      width: plotWidth,
      height: plotHeight,
      fill: "transparent",
      "pointer-events": "all"
    });
    interaction.addEventListener("pointerdown", handleChartPointer);
    interaction.addEventListener("pointermove", (event) => {
      if (event.pointerType !== "touch" || event.buttons) {
        handleChartPointer(event);
      }
    });
    interaction.addEventListener("pointerleave", hideTooltip);
    elements.chart.appendChild(interaction);
    updateLegend();
  }

  function updateLegend() {
    const showIndex = state.mode !== "percentile";
    const showPercentile = state.mode !== "index";
    elements.chartLegend.replaceChildren();
    if (showIndex) {
      const item = document.createElement("span");
      item.innerHTML = '<i class="legend-line index"></i>';
      item.append("创业板指数");
      elements.chartLegend.appendChild(item);
    }
    if (showPercentile) {
      const item = document.createElement("span");
      item.innerHTML = '<i class="legend-line percentile"></i>';
      item.append("历史百分位");
      elements.chartLegend.appendChild(item);
    }
    if (state.mode === "overlay") {
      const note = document.createElement("span");
      note.textContent = "左轴点位 · 右轴分位";
      elements.chartLegend.appendChild(note);
    }
  }

  function handleChartPointer(event) {
    const geometry = state.chartGeometry;
    if (!geometry) return;
    const bounds = elements.chart.getBoundingClientRect();
    const viewBox = elements.chart.viewBox.baseVal;
    const svgX = (event.clientX - bounds.left) / bounds.width * viewBox.width;
    const ratio = Math.max(
      0,
      Math.min(1, (svgX - geometry.margin.left) / geometry.plotWidth)
    );
    const target =
      geometry.dates[0] +
      ratio * (geometry.dates[geometry.dates.length - 1] - geometry.dates[0]);
    let nearest = 0;
    let distance = Infinity;
    geometry.dates.forEach((date, index) => {
      const candidate = Math.abs(date - target);
      if (candidate < distance) {
        distance = candidate;
        nearest = index;
      }
    });
    const row = geometry.rows[nearest];
    const x = geometry.xScale(dayValue(row.date));
    elements.chart
      .querySelectorAll(".chart-interaction-mark")
      .forEach((node) => node.remove());
    elements.chart.appendChild(
      svgNode("line", {
        class: "chart-interaction-mark",
        x1: x,
        x2: x,
        y1: geometry.margin.top,
        y2: geometry.margin.top + geometry.plotHeight,
        stroke: "var(--muted)",
        "stroke-width": "1",
        "pointer-events": "none"
      })
    );
    if (state.mode !== "percentile") {
      elements.chart.appendChild(
        svgNode("circle", {
          class: "chart-interaction-mark",
          cx: x,
          cy: geometry.yIndex(row.index_close),
          r: "4",
          fill: "var(--index)",
          stroke: "var(--card-solid)",
          "stroke-width": "1.5",
          "pointer-events": "none"
        })
      );
    }
    if (state.mode !== "index") {
      elements.chart.appendChild(
        svgNode("circle", {
          class: "chart-interaction-mark",
          cx: x,
          cy: geometry.yPercentile(row.percentile),
          r: "4",
          fill: "var(--orange)",
          stroke: "var(--card-solid)",
          "stroke-width": "1.5",
          "pointer-events": "none"
        })
      );
    }

    const tooltip = elements.chartTooltip;
    tooltip.replaceChildren();
    const heading = document.createElement("strong");
    heading.textContent = row.date;
    tooltip.appendChild(heading);
    if (state.mode !== "percentile") {
      appendTooltipValue(
        tooltip,
        "创业板指",
        `${numberFormat.format(row.index_close)} 点`
      );
    }
    if (state.mode !== "index") {
      appendTooltipValue(tooltip, "历史分位", `${row.percentile.toFixed(2)}%`);
      appendTooltipValue(tooltip, "吸引力得分", row.score.toFixed(2));
      appendTooltipValue(tooltip, "历史样本", `${row.sample_size} 周`);
    }
    tooltip.style.display = "block";
    const wrapWidth = elements.chartWrap.clientWidth;
    const preferred = x + 10;
    tooltip.style.left =
      preferred + 160 < wrapWidth
        ? `${preferred}px`
        : `${Math.max(4, x - 166)}px`;
    tooltip.style.top = `${Math.max(10, geometry.margin.top + 15)}px`;
    setText(
      elements.chartAnnouncement,
      `${row.date}，创业板指 ${numberFormat.format(row.index_close)} 点，` +
      `吸引力历史分位 ${row.percentile.toFixed(2)}%`
    );
  }

  function appendTooltipValue(container, label, value) {
    const row = document.createElement("div");
    row.className = "tooltip-value";
    const name = document.createElement("span");
    name.textContent = label;
    const content = document.createElement("b");
    content.textContent = value;
    row.append(name, content);
    container.appendChild(row);
  }

  function hideTooltip() {
    elements.chartTooltip.style.display = "none";
    elements.chart
      .querySelectorAll(".chart-interaction-mark")
      .forEach((node) => node.remove());
  }

  async function fetchCachedData(force = false) {
    const url = `${DATA_URL}?v=${force ? Date.now() : "initial"}`;
    const response = await fetch(url, {
      cache: force ? "reload" : "no-store",
      headers: { Accept: "application/json" }
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const data = await response.json();
    if (!data.current || !Array.isArray(data.series) || !data.series.length) {
      throw new Error("数据结构不完整");
    }
    return data;
  }

  async function tryServerRefresh(force = false) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 45000);
    try {
      const response = await fetch("./api/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force }),
        signal: controller.signal,
        cache: "no-store"
      });
      const contentType = response.headers.get("content-type") || "";
      if (!response.ok || !contentType.includes("application/json")) {
        throw new Error("本地更新服务不可用");
      }
      const result = await response.json();
      if (!result.ok || !result.data) {
        throw new Error(result.error || "更新失败");
      }
      return result.data;
    } finally {
      clearTimeout(timeout);
    }
  }

  function setRefreshing(value) {
    state.refreshing = value;
    elements.refreshButton.disabled = value;
    elements.refreshButton.classList.toggle("is-loading", value);
  }

  async function refresh({ force = false, silent = false } = {}) {
    if (state.refreshing) return;
    setRefreshing(true);
    if (!silent) {
      elements.syncText.textContent = force
        ? "正在从数据源更新…"
        : "正在检查最新数据…";
      elements.statusDot.className = "status-dot";
    }
    try {
      let data;
      try {
        data = await tryServerRefresh(force);
      } catch (serverError) {
        data = await fetchCachedData(true);
        if (force) {
          elements.syncText.textContent =
            `已载入托管数据 · ${serverError.message}`;
        }
      }
      render(data);
    } catch (error) {
      if (!silent || !state.data) handleError(error);
    } finally {
      setRefreshing(false);
    }
  }

  function switchMode(mode) {
    state.mode = mode;
    elements.modeButtons.forEach((button) => {
      button.setAttribute(
        "aria-pressed",
        button.dataset.mode === mode ? "true" : "false"
      );
    });
    hideTooltip();
    drawChart();
  }

  function scheduleAutoRefresh() {
    clearInterval(state.refreshTimer);
    state.refreshTimer = setInterval(() => {
      if (document.visibilityState === "visible") {
        refresh({ silent: true });
      }
    }, AUTO_CHECK_MS);
  }

  async function initialize() {
    elements.modeButtons.forEach((button) => {
      button.addEventListener("click", () => switchMode(button.dataset.mode));
    });
    elements.refreshButton.addEventListener("click", () => {
      refresh({ force: true });
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && state.data) {
        refresh({ silent: true });
      }
    });

    try {
      render(await fetchCachedData());
      window.setTimeout(() => refresh({ silent: true }), 600);
    } catch (error) {
      handleError(error);
    }

    scheduleAutoRefresh();
    let resizeFrame = 0;
    new ResizeObserver(() => {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(drawChart);
    }).observe(elements.chartWrap);

    if ("serviceWorker" in navigator && location.protocol !== "file:") {
      navigator.serviceWorker.register("./sw.js").catch((error) => {
        console.warn("Service Worker registration failed", error);
      });
    }
  }

  initialize();
})();
