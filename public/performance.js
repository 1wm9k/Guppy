let monitor,
  monitorEnd = 0;
function unlockMonitor() {
  if (!modelInfo?.tuning?.stream || prefs.live === false) return;
  try {
    monitor ??= new AudioContext();
  } catch {
    return;
  }
  monitor.resume().catch(() => {});
}
async function requestTake(body) {
  if (
    !modelInfo?.tuning?.stream ||
    prefs.live === false ||
    !monitor ||
    monitor.state !== "running"
  )
    return api("job-take", body);
  const response = await fetch("/api/job-take", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, live: true }),
  });
  if (!response.headers.get("content-type")?.includes("ndjson")) {
    const result = await response.json();
    if (result.error) throw Error(result.error);
    return result;
  }
  const ctx = monitor,
    gain = ctx.createGain();
  gain.connect(ctx.destination);
  gain.gain.value = Number(localStorage.guppyVolume || 1);
  const stop = document.createElement("button");
  stop.className = "outline liveStop";
  stop.textContent = tr("Отключить прослушивание", "Mute preview");
  stop.onclick = () => {
    gain.disconnect();
    stop.remove();
  };
  document.body.append(stop);
  let next = monitorEnd,
    pending = "",
    odd = "",
    take;
  try {
    const reader = response.body
      .pipeThrough(new TextDecoderStream())
      .getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const rows = (pending + value).split("\n");
      pending = rows.pop();
      for (const row of rows) {
        const part = JSON.parse(row);
        if (part.error) throw Error(part.error);
        if (part.take) {
          take = part.take;
          continue;
        }
        const bytes = odd + atob(part.pcm),
          n = bytes.length >> 1;
        odd = bytes.slice(n * 2);
        if (!n) continue;
        const buffer = ctx.createBuffer(1, n, part.rate),
          channel = buffer.getChannelData(0);
        for (let i = 0; i < n; i++)
          channel[i] =
            (((bytes.charCodeAt(2 * i) | (bytes.charCodeAt(2 * i + 1) << 8)) <<
              16) >>
              16) /
            32768;
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        src.connect(gain);
        if (next < ctx.currentTime || !next) next = ctx.currentTime + 0.65;
        src.start(next);
        next += buffer.duration;
        monitorEnd = next;
      }
    }
    if (!take) throw Error(tr("Поток прерван", "Stream interrupted"));
    take.monitored = true;
    return take;
  } finally {
    setTimeout(
      () => {
        stop.remove();
        gain.disconnect();
      },
      Math.max(0, next - ctx.currentTime) * 1000 + 100,
    );
  }
}
async function performanceSettings() {
  const el = document.createElement("section");
  el.id = "perf";
  $("#prefEngine").append(el);
  try {
    const s = await api("status"),
      g = s.gpu || {},
      p = s.tuning;
    if (!el.isConnected) return;
    if (!s.external) {
      const row = document.createElement("label");
      row.innerHTML =
        tr(
          "Загружать последнюю модель при запуске",
          "Load last model on startup",
        ) + '<input type="checkbox" id="loadOnStartup">';
      const toggle = row.querySelector("input");
      toggle.checked = s.auto;
      toggle.onchange = async () => {
        toggle.disabled = true;
        try {
          await api("model", { action: "startup", auto: toggle.checked });
          if (modelInfo) modelInfo.auto = toggle.checked;
        } catch (e) {
          toggle.checked = !toggle.checked;
          notify(e.message);
        } finally {
          toggle.disabled = false;
        }
      };
      el.before(row);
    }
    if (!p) return;
    el.innerHTML = "<h2>" + tr("Производительность", "Performance") + "</h2>";
    if (!s.external && !currentProfile().tuning) {
      el.innerHTML += `<label>${tr("Потоки CPU", "CPU threads")}<input type="number" id="cpuCount" min="1" max="128" value="${p.threads}"></label><button class="primary" id="cpuSave">${tr("Применить и перезагрузить", "Apply and reload")}</button>`;
      if (currentProfile().loraOption) {
        $("#cpuSave").insertAdjacentHTML(
          "beforebegin",
          `<label>LoRA · ${tr("Путь к файлу или папке", "File or directory")}<input type="text" id="loraPath"></label><label>${tr("Сила LoRA", "LoRA scale")}<input type="number" step="0.05" id="loraScale"></label>`,
        );
        $("#loraPath").value = activeItem().lora || "";
        $("#loraScale").value = activeItem().loraScale ?? 1;
      }
      $("#cpuSave").onclick = () =>
        changeModel("tune", {
          id: s.active,
          tuning: { ...p, threads: +$("#cpuCount").value },
          ...(currentProfile().loraOption
            ? {
                lora: $("#loraPath").value.trim(),
                loraScale: $("#loraScale").valueAsNumber,
              }
            : {}),
        });
      return;
    }
    if (s.external) {
      el.append(
        tr(
          "Внешний сервер · настройки задаются при запуске",
          "External server · configure at launch",
        ),
      );
      return;
    }
    const check = (id, title) =>
      "<label>" + title + '<input type="checkbox" id="pf_' + id + '"></label>';
    const select = (key, title, start, end) =>
      "<label>" +
      title +
      '<select id="pf_' +
      key +
      '">' +
      Array.from(
        { length: end - start + 1 },
        (_, i) =>
          '<option value="' +
          (i + start) +
          '">' +
          (i + start === -1 ? tr("Авто", "Auto") : i + start) +
          "</option>",
      ).join("") +
      "</select></label>";
    el.insertAdjacentHTML(
      "beforeend",
      "<small>" +
        esc(
          g.name
            ? g.name +
                " · " +
                g.total +
                " MiB · " +
                g.free +
                " MiB " +
                tr("свободно до запуска", "free before load")
            : g.backend || "",
        ) +
        (s.layers != null
          ? "<br>CPU " +
            s.layers +
            " / GPU " +
            (40 - s.layers) +
            " · " +
            esc(g.cpu || "")
          : "") +
        "</small>" +
        select(
          "layers",
          tr("Слои экспертов на CPU", "CPU expert layers"),
          -1,
          40,
        ) +
        "<small>" +
        tr(
          "Меньше слоёв на CPU требует больше видеопамяти. Авто оценивает запас при загрузке.",
          "Fewer CPU layers require more VRAM. Auto estimates available capacity on load.",
        ) +
        "</small>" +
        select("threads", tr("Потоки CPU", "CPU threads"), 1, 128) +
        check("stream", tr("Потоковая генерация", "Streaming generation")) +
        check(
          "live",
          tr("Слушать во время генерации", "Listen during generation"),
        ) +
        "<small>" +
        tr(
          "В потоке кэш подготовки отключён. Если синтез медленнее речи, возможны паузы.",
          "Streaming disables prefill caching. Slow synthesis may cause gaps.",
        ) +
        "</small>" +
        check(
          "cache",
          tr("Кэшировать подготовку дублей", "Reuse take prefill"),
        ) +
        check(
          "reference",
          tr("Кэшировать префикс голоса", "Reuse reference prefix"),
        ) +
        check(
          "overlap",
          tr("Параллельное декодирование", "Overlap codec decoding"),
        ) +
        check("fast", tr("Ускоренный режим CUDA", "CUDA performance mode")) +
        "<small>" +
        tr(
          "Кэш префикса и ускоренный режим могут менять результат при том же seed.",
          "Prefix reuse and CUDA performance mode may change output for the same seed.",
        ) +
        "</small>" +
        '<div class="row"><button class="primary" id="pfApply">' +
        tr("Применить и перезагрузить модель", "Apply and reload model") +
        '</button><button class="outline" id="pfReset">' +
        tr("Сбросить", "Reset") +
        '</button></div><small id="pfStatus"></small>' +
        "<h2>" +
        tr("Тест скорости", "Speed test") +
        "</h2><small>" +
        tr(
          "Сравнит текущие настройки с другим числом потоков CPU и выберет меньший RTF. Два замера после прогрева. Модель перезагрузится, это займёт несколько минут.",
          "Compares current settings with another CPU thread count and keeps the lower RTF. Two runs after warmup. Reloading may take several minutes.",
        ) +
        '</small><button class="outline" id="pfBench">' +
        tr("Подобрать настройки", "Run benchmark") +
        '</button><small id="pfResults" aria-live="polite"></small>',
    );
    const field = (k) => $("#pf_" + k);
    function toggle() {
      for (const k of ["cache", "reference", "overlap"])
        field(k).disabled = field("stream").checked;
      field("live").disabled = !field("stream").checked;
      field("fast").disabled = g.backend !== "cuda";
    }
    function fill(obj) {
      for (const [k, v] of Object.entries(obj))
        field(k)[typeof v === "boolean" ? "checked" : "value"] = v;
      field("live").checked = prefs.live ?? true;
      toggle();
    }
    fill(p);
    field("stream").onchange = toggle;
    $("#pfReset").onclick = () =>
      fill({
        ...p,
        threads: 8,
        layers: -1,
        cache: true,
        fast: false,
        reference: false,
        stream: false,
        overlap: false,
      });
    const apply = $("#pfApply"),
      bench = $("#pfBench"),
      msg = $("#pfStatus"),
      out = $("#pfResults");
    apply.onclick = async () => {
      const tuning = {};
      for (const k in p)
        tuning[k] =
          typeof p[k] === "boolean" ? field(k).checked : +field(k).value;
      apply.disabled = true;
      try {
        await api("model", { action: "tune", id: s.active, tuning });
        prefs.live = field("live").checked;
        savePrefs();
        msg.textContent = tr("Сохранено", "Saved");
        await refreshModel();
        if (el.isConnected) settings();
      } catch (e) {
        msg.textContent = e.message;
      }
      apply.disabled = false;
    };
    let running = false;
    async function poll(start = false) {
      if (!el.isConnected) return;
      try {
        const { bench: b } = await api("benchmark", start ? {} : undefined);
        if (!el.isConnected) return;
        if (b) {
          out.textContent = [
            b.stage
              ? [
                  null,
                  tr("Прогрев и замер 1/2", "Testing 1/2"),
                  tr("Перезагрузка и замер 2/2", "Reloading and testing 2/2"),
                  tr("Возврат настроек", "Restoring settings"),
                ][b.stage]
              : b.error || "",
            ...b.results.map(
              (r, i) =>
                (b.winner === i ? "✓ " : "") +
                r.tuning.threads +
                " CPU · RTF " +
                r.rtf.toFixed(2),
            ),
          ].join("   ");
          if (running && !b.stage) {
            settings();
            return;
          }
          running = !!b.stage;
        }
        const state = await api("status");
        if (!el.isConnected) return;
        if (
          !running &&
          state.ready &&
          (s.phase !== state.phase ||
            state.layers !== s.layers ||
            state.gpu?.free !== s.gpu?.free)
        ) {
          settings();
          return;
        }
        bench.disabled = running || state.busy || !state.ready || busy;
        apply.disabled =
          running || state.busy || state.phase === "loading" || busy;
        if (!running) msg.textContent = state.error || phases[state.phase];
      } catch (e) {
        out.textContent = e.message;
      }
      if (!start && el.isConnected) setTimeout(poll, 2300);
    }
    bench.onclick = () => {
      bench.disabled = true;
      poll(true);
    };
    poll();
  } catch (e) {
    el.textContent = e.message;
  }
}
