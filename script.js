"use strict";

// ============================================================
// MOSFET INTERACTIVE LAB
// NMOS / PMOS 교육용 시뮬레이터
// 교육용 근사 모델이며 정량적인 SPICE 모델은 아님
// ============================================================

/* 1. 기본 설정 */
const $ = (id) => document.getElementById(id);
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const fmt = (v, digits = 2) => Number(v).toFixed(digits);

// Animation is linked to calculated drain current (not a fixed particle count).
function getCurrentAnimationSettings(model) {
    if (!model.currentEnabled || model.magnitude <= 0) {
        return { count: 0, duration: 2.55, radius: 3.5, fraction: 0 };
    }

    const fraction = clamp(model.magnitude / 160, 0, 1);

    return {
        count: clamp(2 + Math.round(fraction * 13), 2, 15),
        duration: clamp(2.55 / (1 + model.magnitude / 72), 0.42, 2.55),
        radius: 3.5 + 2.0 * fraction,
        fraction
    };
}

function signed(v, digits = 2) {
    if (Math.abs(v) < 1e-9) return (0).toFixed(digits);
    return `${v > 0 ? "+" : "−"}${Math.abs(v).toFixed(digits)}`;
}

function formatVoltage(v) {
    return `${signed(v)} V`;
}

let deviceType = "NMOS";
let currentStep = 1;

const welcomePage = $("welcomePage");
const labPage = $("labPage");
const gateSlider = $("gateVoltage");
const drainSlider = $("drainVoltage");
const dopingSlider = $("doping");
const oxideSlider = $("oxideThickness");
let channelLengthSlider = $("channelLength");

// 이전 HTML에 채널 길이 슬라이더가 없는 경우에도 사용할 수 있도록
// 조건 조절 영역에 자동으로 추가한다. 이미 있으면 중복 생성하지 않는다.
if (!channelLengthSlider) {
    const resetButton = $("resetBtn");
    const controlParent = resetButton?.parentElement;

    if (controlParent) {
        const group = document.createElement("div");
        group.className = "control-group";

        group.innerHTML = `
            <label for="channelLength">
                채널 길이 L
                <span id="channelLengthValue" class="control-value">1.0 μm</span>
            </label>

            <input
                type="range"
                id="channelLength"
                min="0.5"
                max="3.0"
                step="0.1"
                value="1.0"
            >

            <div class="range-labels">
                <span>짧음 · 0.5 μm</span>
                <span>김 · 3.0 μm</span>
            </div>

            <small class="control-hint">
                밴드 그림에서 채널 폭과 전위 변화 구간을 조절하는 교육용 설정입니다.
            </small>`;

        controlParent.insertBefore(group, resetButton);
        channelLengthSlider = group.querySelector("#channelLength");
    }
}

const graphColors = [
    "#60a5fa",
    "#fbbf24",
    "#4ade80",
    "#f472b6",
    "#a78bfa",
    "#fb923c"
];

const DIFFUSION_COLOR = "#a78bfa";
const ELECTRON_COLOR = "#38bdf8";
const HOLE_COLOR = "#f472b6";
const CHANNEL_COLOR = "#4ade80";
const CURRENT_COLOR = "#fbbf24";

/* 2. 입력값 */
function readControls() {
    return {
        vgs: Number(gateSlider?.value ?? 0),
        vds: Number(drainSlider?.value ?? 0),
        doping: Number(dopingSlider?.value ?? 5),
        tox: Number(oxideSlider?.value ?? 5),
        length: Number(channelLengthSlider?.value ?? 1)
    };
}

/* 3. MOSFET 교육용 전류 모델 */
function calculateModel(values = readControls(), type = deviceType) {
    const polarity = type === "NMOS" ? 1 : -1;

    const effectiveVgs = polarity * values.vgs;
    const effectiveVds = polarity * values.vds;

    // 기판 도핑이 높아질수록 문턱전압이 높아지는 근사 모델
    const vthAbs = clamp(
        0.72 + 0.075 * (values.doping - 1) + 0.047 * (values.tox - 2),
        0.42,
        1.70
    );

    const vth = polarity * vthAbs;
    const overdrive = effectiveVgs - vthAbs;
    const channelExists = overdrive > 0;

    // 도핑 농도 증가에 따른 이동도 감소를 단순 반영
    const dopingMobilityFactor = clamp(
        1 - 0.045 * (values.doping - 5),
        0.72,
        1.18
    );

    const beta =
        150 *
        (5 / values.tox) *
        (1 / values.length) *
        dopingMobilityFactor;

    const lambda = 0.025 + 0.02 / values.length;

    let state = "cutoff";
    let region = "차단 영역";
    let magnitude = 0;
    let id = 0;
    let pinchOff = false;
    let currentEnabled = false;
    let reason = "";

    if (!channelExists) {
        state = "cutoff";
        region = "차단 영역";

        reason =
            `게이트 전압의 유효 크기 ${fmt(effectiveVgs)} V가 ` +
            `문턱전압 ${fmt(vthAbs)} V보다 작아 반전 채널이 형성되지 않았습니다.`;

    } else if (Math.abs(effectiveVds) < 1e-8) {
        state = "zeroBias";
        region = "채널 형성 · 무전류";

        reason =
            "게이트 전압이 문턱전압을 넘어 반전 채널이 형성되었습니다. " +
            "그러나 VDS가 0 V이므로 채널 양단의 전위차가 없어 순 드레인 전류는 0입니다.";

    } else if (effectiveVds < 0) {
        state = "reverse";
        region = "역방향 드레인 바이어스";

        reason =
            "반전 채널은 형성되어 있지만 드레인 전압의 극성이 정상 동작 방향과 반대입니다. " +
            "이 교육용 모델에서는 역방향 전류와 바디 다이오드를 계산하지 않습니다.";

    } else {
        currentEnabled = true;

        const vd = effectiveVds;
        const vov = overdrive;

        if (vd < vov) {
            state = "linear";
            region = "선형(트라이오드) 영역";

            magnitude =
                beta *
                (vov * vd - 0.5 * vd * vd) *
                (1 + lambda * vd);

        } else {
            state = "saturation";
            region = "포화 영역";
            pinchOff = true;

            magnitude =
                0.5 *
                beta *
                vov *
                vov *
                (1 + lambda * vd);
        }

        magnitude = Math.max(0, magnitude);
        id = polarity * magnitude;

        reason = state === "linear"
            ? `반전 채널이 형성되어 있습니다. 오버드라이브 전압 ${fmt(vov)} V보다 드레인-소스 전압의 크기 ${fmt(vd)} V가 작아 선형 영역으로 동작합니다.`
            : `반전 채널이 형성되어 있습니다. 드레인-소스 전압의 크기 ${fmt(vd)} V가 오버드라이브 전압 ${fmt(vov)} V 이상이므로 드레인 쪽에서 핀치오프가 발생합니다.`;
    }

    return {
        ...values,
        type,
        polarity,
        effectiveVgs,
        effectiveVds,
        vthAbs,
        vth,
        overdrive,
        beta,
        lambda,
        dopingMobilityFactor,
        channelExists,
        currentEnabled,
        state,
        region,
        magnitude,
        id,
        pinchOff,
        reason
    };
}

/* 4. 소자 선택 및 입력 범위 */
function setDevice(type, resetVoltages = true) {
    deviceType = type === "PMOS" ? "PMOS" : "NMOS";

    for (const slider of [gateSlider, drainSlider]) {
        if (!slider) continue;

        slider.min = "-2";
        slider.max = "2";
        slider.step = "0.01";

        if (resetVoltages) slider.value = "0";
    }

    const badge = $("deviceBadge");

    if (badge) {
        badge.textContent =
            `${deviceType} · ${deviceType === "NMOS" ? "전자 채널" : "정공 채널"}`;
    }

    $("chooseNMOS")?.classList.toggle("selected", deviceType === "NMOS");
    $("choosePMOS")?.classList.toggle("selected", deviceType === "PMOS");

    updateRangeLabels();
    updateAll();
}

function updateRangeLabels() {
    const labels =
        "<span>−2.0 V</span><span>0 V</span><span>+2.0 V</span>";

    if ($("gateRangeLabels")) {
        $("gateRangeLabels").innerHTML = labels;
    }

    if ($("drainRangeLabels")) {
        $("drainRangeLabels").innerHTML = labels;
    }
}

/* 5. 입력값 표시 */
function updateReadouts(model) {
    if ($("gateValue")) {
        $("gateValue").textContent = formatVoltage(model.vgs);
    }

    if ($("drainValue")) {
        $("drainValue").textContent = formatVoltage(model.vds);
    }

    if ($("dopingValue")) {
        $("dopingValue").textContent = `${fmt(model.doping, 0)} 단계`;
    }

    if ($("oxideValue")) {
        $("oxideValue").textContent = `${fmt(model.tox, 1)} nm`;
    }

    if ($("channelLengthValue")) {
        $("channelLengthValue").textContent = `${fmt(model.length, 1)} μm`;
    }
}

/* 6. MOSFET 구조도 */
function drawDevice(model) {
    const host = $("deviceDiagram");
    if (!host) return;

    const W = 620;
    const surfaceY = 155;

    const channelWidth =
        150 + ((model.length - 0.5) / 2.5) * 100;

    const sourceDrainWidth = channelWidth * 0.5;
    const structureLeft =
        (W - channelWidth - 2 * sourceDrainWidth) / 2;

    const sourceLeft = structureLeft;
    const sourceRight = sourceLeft + sourceDrainWidth;
    const x0 = sourceRight;
    const x1 = x0 + channelWidth;
    const drainLeft = x1;
    const drainRight = drainLeft + sourceDrainWidth;

    const oxideWidth = channelWidth;
    const oxideX = x0;
    const oxideHeight =
        8 + ((model.tox - 2) / 8) * 16;
    const oxideY = surfaceY - oxideHeight;

    const gateWidth = channelWidth;
    const gateX = x0;
    const gateHeight = 28;
    const gateY = oxideY - gateHeight;

    const carrierColor =
        model.type === "NMOS" ? ELECTRON_COLOR : HOLE_COLOR;

    const carrierName =
        model.type === "NMOS" ? "전자" : "정공";

    const diffusionLabel =
        model.type === "NMOS" ? "N+" : "P+";

    const substrateLabel =
        model.type === "NMOS" ? "P형 기판" : "N형 웰 / 기판";

    let channelPath = "";
    let pinchX = x1;

    if (model.channelExists) {
        const vov = model.overdrive;
        const vd = model.effectiveVds;

        if (model.state === "zeroBias" || model.state === "reverse") {
            const thickness = 19;

            channelPath =
                `M ${x0} ${surfaceY} ` +
                `L ${x1} ${surfaceY} ` +
                `L ${x1} ${surfaceY + thickness} ` +
                `L ${x0} ${surfaceY + thickness} Z`;

        } else if (model.state === "linear") {
            const upper = [];
            const lower = [];
            const samples = 32;

            for (let i = 0; i <= samples; i++) {
                const t = i / samples;

                const localOverdrive =
                    Math.max(0, vov - vd * t);

                const thickness =
                    19 * Math.sqrt(
                        localOverdrive / Math.max(vov, 1e-8)
                    );

                const x = x0 + channelWidth * t;

                upper.push([x, surfaceY]);
                lower.push([
                    x,
                    surfaceY + Math.max(3.5, thickness)
                ]);
            }

            const upperPath = upper
                .map(([x, y], i) =>
                    `${i === 0 ? "M" : "L"} ${x} ${y}`
                )
                .join(" ");

            const lowerPath = lower.reverse()
                .map(([x, y]) => `L ${x} ${y}`)
                .join(" ");

            channelPath = `${upperPath} ${lowerPath} Z`;

        } else if (model.state === "saturation") {
            const pinchRatio =
                clamp(vov / vd, 0.08, 0.96);

            pinchX = x0 + channelWidth * pinchRatio;

            const upper = [];
            const lower = [];
            const samples = 36;

            for (let i = 0; i <= samples; i++) {
                const t = i / samples;
                const x = x0 + (pinchX - x0) * t;
                const thickness =
                    19 * Math.sqrt(Math.max(0, 1 - t));

                upper.push([x, surfaceY]);
                lower.push([x, surfaceY + thickness]);
            }

            const upperPath = upper
                .map(([x, y], i) =>
                    `${i === 0 ? "M" : "L"} ${x} ${y}`
                )
                .join(" ");

            const lowerPath = lower.reverse()
                .map(([x, y]) => `L ${x} ${y}`)
                .join(" ");

            channelPath = `${upperPath} ${lowerPath} Z`;
        }
    }

    // 기판 다수 캐리어
    // NMOS: P형 기판의 양공
    // PMOS: N형 기판의 전자
    const bodyCarrierColor =
        model.type === "NMOS" ? HOLE_COLOR : ELECTRON_COLOR;

    const bodyCarrierName =
        model.type === "NMOS" ? "기판 양공" : "기판 전자";

    const bodyCarrierCount =
        5 + Math.round(model.doping * 4);

    let bodyCarrierDots = "";

    const bodyCarrierRows = 3;
    const dotsPerRow =
        Math.ceil(bodyCarrierCount / bodyCarrierRows);

    for (let i = 0; i < bodyCarrierCount; i++) {
        const row = Math.floor(i / dotsPerRow);
        const col = i % dotsPerRow;

        const rowCount = Math.min(
            dotsPerRow,
            bodyCarrierCount - row * dotsPerRow
        );

        const x = rowCount <= 1
            ? 310
            : 55 + col * (510 / (rowCount - 1)) + (row % 2) * 5;

        const y = 214 + row * 22;

        bodyCarrierDots += `
            <circle
                cx="${x.toFixed(1)}"
                cy="${y}"
                r="2.6"
                fill="${bodyCarrierColor}"
                stroke="#f8fafc"
                stroke-width="0.35"
                opacity="0.9"
            />`;
    }

    // 전류량 연동 캐리어 애니메이션
    let carriers = "";

    const animationSettings =
        getCurrentAnimationSettings(model);

    if (
        model.channelExists &&
        model.currentEnabled &&
        model.magnitude > 0
    ) {
        const particleCount = animationSettings.count;
        const duration = animationSettings.duration;
        const radius = animationSettings.radius;

        const startX = sourceLeft + 10;
        const endX = drainRight - 10;
        const carrierY = surfaceY + 9;

        const carrierPath =
            `M ${startX} ${carrierY} L ${endX} ${carrierY}`;

        for (let i = 0; i < particleCount; i++) {
            const begin =
                -(i * duration / particleCount).toFixed(2);

            carriers += `
                <circle
                    r="${radius.toFixed(2)}"
                    fill="${carrierColor}"
                    stroke="#e0f2fe"
                    stroke-width="1.0"
                    opacity="0.98"
                >
                    <animateMotion
                        dur="${duration.toFixed(2)}s"
                        begin="${begin}s"
                        repeatCount="indefinite"
                        path="${carrierPath}"
                    />
                    <animate
                        attributeName="opacity"
                        values="0.7;1;0.7"
                        dur="1.1s"
                        repeatCount="indefinite"
                    />
                </circle>`;
        }

    } else if (model.channelExists) {
        // 채널이 있으나 순전류가 없는 상태
        const stationaryCount = clamp(
            3 + Math.round(model.overdrive * 7),
            3,
            12
        );

        const limitX =
            model.state === "saturation" ? pinchX : x1;

        for (let i = 0; i < stationaryCount; i++) {
            const ratio = (i + 0.5) / stationaryCount;
            const x = x0 + (limitX - x0) * ratio;

            carriers += `
                <circle
                    cx="${x.toFixed(2)}"
                    cy="${surfaceY + 9}"
                    r="4.2"
                    fill="${carrierColor}"
                    stroke="#e0f2fe"
                    stroke-width="1.0"
                    opacity="0.95"
                />`;
        }
    }

    let statusText = "반전 채널 없음 · 차단 상태";

    if (model.channelExists) {
        if (model.state === "zeroBias") {
            statusText = "반전 채널 형성 완료 · VDS = 0 V";
        } else if (model.state === "reverse") {
            statusText = "반전 채널 형성 · 역방향 드레인 바이어스";
        } else if (model.state === "linear") {
            statusText = "반전 채널 형성 · 선형 영역";
        } else if (model.state === "saturation") {
            statusText = "반전 채널 형성 · 드레인 쪽 핀치오프";
        }
    }

    let currentArrow = "";

    if (model.currentEnabled) {
        if (model.type === "NMOS") {
            currentArrow = `
                <line
                    x1="${drainRight - 10}"
                    y1="367"
                    x2="${sourceLeft + 10}"
                    y2="367"
                    stroke="${CURRENT_COLOR}"
                    stroke-width="3"
                    marker-end="url(#currentArrow)"
                />
                <text
                    x="310"
                    y="390"
                    fill="${CURRENT_COLOR}"
                    font-size="11"
                    text-anchor="middle"
                >
                    관습적 전류 ID: Drain → Source
                </text>`;
        } else {
            currentArrow = `
                <line
                    x1="${sourceLeft + 10}"
                    y1="367"
                    x2="${drainRight - 10}"
                    y2="367"
                    stroke="${CURRENT_COLOR}"
                    stroke-width="3"
                    marker-end="url(#currentArrow)"
                />
                <text
                    x="310"
                    y="390"
                    fill="${CURRENT_COLOR}"
                    font-size="11"
                    text-anchor="middle"
                >
                    관습적 전류 ID: Source → Drain
                </text>`;
        }
    }

    let carrierDirection = "";

    if (model.currentEnabled) {
        carrierDirection = `
            <line
                x1="${sourceLeft + 10}"
                y1="322"
                x2="${drainRight - 10}"
                y2="322"
                stroke="${carrierColor}"
                stroke-width="2"
                stroke-dasharray="5 5"
                marker-end="url(#carrierArrow)"
            />
            <text
                x="310"
                y="345"
                fill="${carrierColor}"
                font-size="11"
                text-anchor="middle"
            >
                ${carrierName} 이동: Source → Drain
            </text>`;
    }

    let noCurrentNote = "";

    if (model.state === "zeroBias") {
        noCurrentNote = `
            <text
                x="310"
                y="326"
                fill="#93c5fd"
                font-size="11"
                text-anchor="middle"
            >
                채널 형성 완료 · VDS = 0 V · 순전류 없음
            </text>`;

    } else if (model.state === "reverse") {
        noCurrentNote = `
            <text
                x="310"
                y="326"
                fill="#fbbf24"
                font-size="11"
                text-anchor="middle"
            >
                역방향 바이어스 · 교육용 모델에서 전류 계산 안 함
            </text>`;
    }

    let pinchOffLabel = "";

    if (model.pinchOff) {
        const pinchLabelX = (pinchX + x1) / 2;

        pinchOffLabel = `
            <line
                x1="${pinchX}"
                y1="${surfaceY + 3}"
                x2="${x1}"
                y2="${surfaceY + 3}"
                stroke="#fbbf24"
                stroke-width="2"
                stroke-dasharray="4 4"
            />
            <text
                x="${pinchLabelX}"
                y="${surfaceY + 39}"
                fill="#fbbf24"
                font-size="10"
                text-anchor="middle"
            >
                Pinch-off
            </text>
            <text
                x="${pinchLabelX}"
                y="${surfaceY + 54}"
                fill="#fbbf24"
                font-size="9"
                text-anchor="middle"
            >
                공핍 영역
            </text>`;
    }

    // MOSFET 구조 SVG
    host.innerHTML = `
    <svg
        viewBox="0 0 620 410"
        role="img"
        aria-label="${model.type} MOSFET 구조와 캐리어 이동"
    >
        <defs>
            <linearGradient
                id="substrateGradient"
                x1="0"
                x2="0"
                y1="0"
                y2="1"
            >
                <stop offset="0" stop-color="#64748b" />
                <stop offset="1" stop-color="#26364b" />
            </linearGradient>

            <marker
                id="currentArrow"
                markerWidth="8"
                markerHeight="8"
                refX="6"
                refY="3"
                orient="auto"
            >
                <path
                    d="M0,0 L6,3 L0,6 Z"
                    fill="${CURRENT_COLOR}"
                />
            </marker>

            <marker
                id="carrierArrow"
                markerWidth="8"
                markerHeight="8"
                refX="6"
                refY="3"
                orient="auto"
            >
                <path
                    d="M0,0 L6,3 L0,6 Z"
                    fill="${carrierColor}"
                />
            </marker>
        </defs>

        <rect
            x="35"
            y="${surfaceY}"
            width="550"
            height="125"
            rx="5"
            fill="url(#substrateGradient)"
            stroke="#8294ab"
            stroke-width="1.2"
        />

        ${bodyCarrierDots}

        <rect
            x="${sourceLeft}"
            y="${surfaceY}"
            width="${sourceDrainWidth}"
            height="70"
            rx="3"
            fill="${DIFFUSION_COLOR}"
            stroke="#ddd6fe"
            stroke-width="1.3"
        />

        <rect
            x="${drainLeft}"
            y="${surfaceY}"
            width="${sourceDrainWidth}"
            height="70"
            rx="3"
            fill="${DIFFUSION_COLOR}"
            stroke="#ddd6fe"
            stroke-width="1.3"
        />

        <text
            x="${sourceLeft + sourceDrainWidth / 2}"
            y="${surfaceY + 27}"
            fill="#111827"
            font-size="11"
            font-weight="800"
            text-anchor="middle"
        >${diffusionLabel}</text>

        <text
            x="${sourceLeft + sourceDrainWidth / 2}"
            y="${surfaceY + 45}"
            fill="#111827"
            font-size="10"
            font-weight="700"
            text-anchor="middle"
        >Source</text>

        <text
            x="${drainLeft + sourceDrainWidth / 2}"
            y="${surfaceY + 27}"
            fill="#111827"
            font-size="11"
            font-weight="800"
            text-anchor="middle"
        >${diffusionLabel}</text>

        <text
            x="${drainLeft + sourceDrainWidth / 2}"
            y="${surfaceY + 45}"
            fill="#111827"
            font-size="10"
            font-weight="700"
            text-anchor="middle"
        >Drain</text>

        <rect
            x="${oxideX}"
            y="${oxideY}"
            width="${oxideWidth}"
            height="${oxideHeight}"
            rx="2"
            fill="#67e8f9"
            fill-opacity="0.85"
            stroke="#a5f3fc"
            stroke-width="1.2"
        />

        <line
            x1="${oxideX - 3}"
            y1="${oxideY + oxideHeight / 2}"
            x2="${oxideX - 17}"
            y2="${oxideY + oxideHeight / 2}"
            stroke="#67e8f9"
            stroke-width="1.2"
        />

        <text
            x="${oxideX - 21}"
            y="${oxideY + oxideHeight / 2 + 4}"
            fill="#a5f3fc"
            font-size="10"
            text-anchor="end"
        >SiO₂</text>

        <rect
            x="${gateX}"
            y="${gateY}"
            width="${gateWidth}"
            height="${gateHeight}"
            rx="4"
            fill="#64748b"
            stroke="#cbd5e1"
            stroke-width="1.5"
        />

        <text
            x="${gateX + gateWidth / 2}"
            y="${gateY + 19}"
            fill="#f8fafc"
            font-size="13"
            font-weight="800"
            text-anchor="middle"
        >Gate</text>

        ${model.channelExists
            ? `<path
                d="${channelPath}"
                fill="${CHANNEL_COLOR}"
                stroke="#bbf7d0"
                stroke-width="1.2"
                opacity="0.97"
            />`
            : `<line
                x1="${x0}"
                y1="${surfaceY + 4}"
                x2="${x1}"
                y2="${surfaceY + 4}"
                stroke="${CHANNEL_COLOR}"
                stroke-width="2"
                stroke-dasharray="5 6"
                opacity="0.3"
            />`
        }

        ${pinchOffLabel}
        ${carriers}
        ${carrierDirection}
        ${noCurrentNote}
        ${currentArrow}

        <text
            x="310"
            y="20"
            fill="#cbd5e1"
            font-size="11"
            text-anchor="middle"
        >${statusText}</text>

        <text
            x="310"
            y="290"
            fill="#e2e8f0"
            font-size="12"
            text-anchor="middle"
            font-weight="700"
        >${substrateLabel} · 다수 캐리어 ${bodyCarrierName}</text>

        <text
            x="310"
            y="304"
            fill="${bodyCarrierColor}"
            font-size="10"
            text-anchor="middle"
        >도핑 단계 ${model.doping}/10 · 점 표시 ${bodyCarrierCount}개</text>

        <text
            x="310"
            y="407"
            fill="#94a3b8"
            font-size="9"
            text-anchor="middle"
        >단면은 원리 이해를 위한 개념도이며 실제 치수 비율과 다릅니다.</text>
    </svg>`;

    const legend =
        host.parentElement?.querySelector(".structure-legend");

    if (legend) {
        legend.innerHTML = `
            <span>
                <i class="legend-dot source-dot"></i>
                Source / Drain
            </span>

            <span>
                <i class="legend-dot channel-dot"></i>
                반전 채널
            </span>

            <span>
                <i class="legend-dot oxide-dot"></i>
                산화막
            </span>

            <span>
                <i class="legend-dot substrate-dot"></i>
                기판
            </span>

            <span>
                <i class="legend-dot ${model.type === "NMOS" ? "hole-dot" : "electron-dot"}"></i>
                기판 다수 캐리어
            </span>

            <span>
                <i class="legend-dot ${model.type === "NMOS" ? "electron-dot" : "hole-dot"}"></i>
                채널 캐리어 ${carrierName}
            </span>

            <span>
                <i class="legend-dot current-dot"></i>
                관습적 전류
            </span>`;
    }
}

/* 7. 구조 화면 설명 */
function updateStructureText(model) {
    const description = $("structureDescription");
    const flow = $("flowStatus");
    const threshold = $("structureThreshold");

    if (description) {
        description.textContent = model.type === "NMOS"
            ? "NMOS는 P형 기판에 N+ 소스와 드레인이 형성된 구조입니다. 기판 도핑 단계가 높아질수록 그림의 다수 캐리어인 양공 밀도가 증가하고, 단순 모델에서는 문턱전압도 높아져 같은 게이트 전압에서 채널과 전류가 감소할 수 있습니다. 게이트 전압이 문턱값을 넘으면 전자가 모여 반전 채널을 형성합니다."
            : "PMOS는 N형 웰(또는 N형 기판)에 P+ 소스와 드레인이 형성된 구조입니다. 기판 도핑 단계가 높아질수록 그림의 다수 캐리어인 전자 밀도가 증가하고, 단순 모델에서는 문턱전압과 이동도 변화가 전류에 영향을 줍니다. 게이트 전압이 음의 문턱 조건에 도달하면 정공 반전 채널이 형성됩니다.";
    }

    if (flow) {
        if (!model.channelExists) {
            flow.textContent = "현재 상태: 차단. 게이트 전압이 문턱 조건에 도달하지 않아 반전 채널이 형성되지 않았습니다.";
        } else if (model.state === "zeroBias") {
            flow.textContent = "반전 채널 형성 완료. VDS = 0 V이므로 채널은 존재하지만 양단 전위차가 없어 순 드레인 전류는 0입니다.";
        } else if (model.state === "reverse") {
            flow.textContent = "반전 채널은 형성되어 있습니다. 다만 드레인 전압의 극성이 정상 동작 방향과 반대이므로 현재 교육용 모델에서는 전류를 계산하지 않습니다.";
        } else if (model.type === "NMOS") {
            flow.textContent = model.pinchOff
                ? "반전 채널이 형성되고 전자가 Source에서 Drain으로 이동합니다. 포화 영역이므로 Drain 근처에서 핀치오프가 발생합니다. 관습적 전류는 Drain에서 Source 방향입니다."
                : "반전 채널이 형성되고 전자가 Source에서 Drain으로 이동합니다. 채널은 Drain까지 이어지며 관습적 전류는 반대 방향인 Drain에서 Source로 흐릅니다.";
        } else {
            flow.textContent = model.pinchOff
                ? "정공이 Source에서 Drain으로 이동하며 드레인 근처에 핀치오프가 형성됩니다. 관습적 전류도 Source에서 Drain 방향입니다."
                : "정공과 관습적 전류가 Source에서 Drain 방향으로 흐릅니다.";
        }
    }

    if (threshold) {
        let channelMessage;

        if (!model.channelExists) {
            channelMessage = "채널 형성 전";
        } else if (model.state === "zeroBias") {
            channelMessage = "반전 채널 형성 완료 · VDS = 0";
        } else if (model.state === "reverse") {
            channelMessage = "채널 형성 · 역방향 드레인 바이어스";
        } else {
            channelMessage = "반전 채널 형성";
        }

        threshold.innerHTML = `
            문턱전압: <strong>${formatVoltage(model.vth)}</strong>
            <span class="threshold-state ${model.channelExists ? "" : "off"}">· ${channelMessage}</span>
            <br>채널 형성 조건: ${model.type === "NMOS" ? "VGS > VTH" : "VGS < VTH"}
            <br>정상 방향의 전류 조건: ${model.type === "NMOS" ? "VDS > 0" : "VDS < 0"}`;
    }
}

/* 8. 동작 결과 화면 */
function updateResults(model) {
    const state = $("operationState");
    const sub = $("operationSub");
    const channel = $("channelState");
    const threshold = $("thresholdValue");
    const current = $("currentValue");
    const explanation = $("resultExplanation");

    if (state) {
        state.textContent = model.region;

        state.classList.toggle(
            "state-on",
            model.channelExists && model.state !== "reverse"
        );

        state.classList.toggle(
            "state-off",
            !model.channelExists || model.state === "reverse"
        );
    }

    if (sub) {
        if (!model.channelExists) {
            sub.textContent = "문턱전압 미달 · 채널 미형성";
        } else if (model.state === "zeroBias") {
            sub.textContent = "채널 형성 완료 · VDS = 0 · 전류 0";
        } else if (model.state === "reverse") {
            sub.textContent = "채널은 존재하지만 정상 전류 방향과 반대";
        } else if (model.state === "saturation") {
            sub.textContent = "핀치오프 형성 · 채널 길이 변조 포함";
        } else {
            sub.textContent = "반전 채널 형성 · 선형 영역";
        }
    }

    if (channel) {
        channel.textContent = !model.channelExists
            ? "반전 채널 없음"
            : model.state === "zeroBias"
                ? "채널 형성 · 균일한 채널"
                : model.state === "reverse"
                    ? "채널 형성 · 역방향 바이어스"
                    : model.pinchOff
                        ? "채널 형성 · Drain 쪽 핀치오프"
                        : "채널 형성 · Drain까지 연결";
    }

    if (threshold) {
        threshold.textContent = formatVoltage(model.vth);
    }

    if (current) {
        current.textContent = `${signed(model.id, 2)} μA`;
    }

    if (explanation) {
        explanation.textContent = `${model.reason}

현재 계산된 드레인 전류: ID = ${signed(model.id, 2)} μA.
기판 도핑 단계 ${model.doping}/10 · 문턱전압 ${formatVoltage(model.vth)} · 이동도 보정 ${fmt(model.dopingMobilityFactor, 2)}배.
${model.currentEnabled
    ? `전류 연동 캐리어 애니메이션: ${getCurrentAnimationSettings(model).count}개 · 이동 주기 ${fmt(getCurrentAnimationSettings(model).duration, 2)}초 (전류가 커질수록 입자 수가 늘고 이동이 빨라집니다).`
    : "현재 순전류가 0이므로 이동 애니메이션은 멈춥니다."}

채널 형성 여부는 게이트 전압으로 결정됩니다. VDS = 0 V인 경우에도 채널은 유지되지만 순 드레인 전류는 0입니다.

PMOS의 드레인 전류가 음수인 것은 드레인 단자로 들어가는 전류를 양수로 정의한 부호 규약 때문입니다.

전류 크기와 도핑 영향은 교육용 근사 모델의 결과이며 실제 소자의 측정값은 아닙니다.`;
    }
}

/* 9. Canvas 그래프 공통 함수 */
function setupCanvas(canvas) {
    if (!canvas) return null;

    const rect = canvas.getBoundingClientRect();
    const width = Math.max(280, Math.floor(rect.width || 480));
    const height = 290;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    canvas.style.height = `${height}px`;

    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    return { ctx, width, height };
}

function drawSignedAxes(ctx, width, height, maxAbsY, yLabel) {
    const margin = {
        left: 55,
        right: 15,
        top: 18,
        bottom: 42
    };

    const plot = {
        left: margin.left,
        right: width - margin.right,
        top: margin.top,
        bottom: height - margin.bottom
    };

    const plotW = plot.right - plot.left;

    const xToPx = (x) =>
        plot.left + ((x + 2) / 4) * plotW;

    const yToPx = (y) =>
        plot.top +
        ((maxAbsY - y) / (2 * maxAbsY)) *
        (plot.bottom - plot.top);

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "#0e192a";
    ctx.fillRect(0, 0, width, height);
    ctx.font = "10px Segoe UI, Malgun Gothic, sans-serif";

    // X축 눈금
    for (let i = 0; i <= 4; i++) {
        const xValue = -2 + i;
        const x = xToPx(xValue);

        ctx.strokeStyle = "#33465f";
        ctx.lineWidth = 1;

        ctx.beginPath();
        ctx.moveTo(x, plot.top);
        ctx.lineTo(x, plot.bottom);
        ctx.stroke();

        ctx.fillStyle = "#a8b7ca";
        ctx.textAlign = "center";

        ctx.fillText(
            xValue > 0 ? `+${xValue}` : `${xValue}`,
            x,
            plot.bottom + 15
        );
    }

    // Y축 눈금
    for (let i = -2; i <= 2; i++) {
        const yValue = maxAbsY * i / 2;
        const y = yToPx(yValue);

        ctx.strokeStyle = "#33465f";

        ctx.beginPath();
        ctx.moveTo(plot.left, y);
        ctx.lineTo(plot.right, y);
        ctx.stroke();

        ctx.fillStyle = "#a8b7ca";
        ctx.textAlign = "right";

        const label =
            Math.abs(yValue) < 1e-8
                ? "0"
                : fmt(yValue, maxAbsY < 2 ? 2 : 0);

        ctx.fillText(label, plot.left - 7, y + 3);
    }

    // X=0 중심선
    ctx.strokeStyle = "#e2e8f0";
    ctx.lineWidth = 1.4;

    ctx.beginPath();
    ctx.moveTo(xToPx(0), plot.top);
    ctx.lineTo(xToPx(0), plot.bottom);
    ctx.stroke();

    // Y=0 중심선
    ctx.beginPath();
    ctx.moveTo(plot.left, yToPx(0));
    ctx.lineTo(plot.right, yToPx(0));
    ctx.stroke();

    // 축 이름
    ctx.fillStyle = "#cbd5e1";
    ctx.textAlign = "center";

    ctx.fillText(
        "전압 (V)",
        (plot.left + plot.right) / 2,
        height - 7
    );

    ctx.save();
    ctx.translate(12, (plot.top + plot.bottom) / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(yLabel, 0, 0);
    ctx.restore();

    return { plot, xToPx, yToPx };
}

/* 10. 그래프 전류 계산 */
function plotCurrent(vgs, vds, values, type = deviceType) {
    return calculateModel(
        { ...values, vgs, vds },
        type
    ).id;
}

/* 11. 출력 특성 그래프 */
function drawOutputGraph(model) {
    const canvas = $("outputGraph");
    const setup = setupCanvas(canvas);

    if (!setup) return;

    const { ctx, width, height } = setup;

    const gateMagnitudes = [0, 0.4, 0.8, 1.2, 1.6, 2.0];

    const gateValues = gateMagnitudes.map(
        v => model.polarity * v
    );

    const curves = [];
    let maxAbsY = 0;

    gateValues.forEach(vgs => {
        const points = [];

        for (let i = 0; i <= 100; i++) {
            const vds = -2 + 4 * i / 100;

            const id = plotCurrent(
                vgs,
                vds,
                model,
                model.type
            );

            points.push({ x: vds, y: id });
            maxAbsY = Math.max(maxAbsY, Math.abs(id));
        }

        curves.push({ vgs, points });
    });

    maxAbsY = Math.max(1, maxAbsY * 1.15);

    const axes = drawSignedAxes(
        ctx,
        width,
        height,
        maxAbsY,
        "ID (μA)"
    );

    curves.forEach((curve, index) => {
        ctx.beginPath();

        curve.points.forEach((point, i) => {
            const x = axes.xToPx(point.x);
            const y = axes.yToPx(point.y);

            if (i === 0) {
                ctx.moveTo(x, y);
            } else {
                ctx.lineTo(x, y);
            }
        });

        ctx.strokeStyle = graphColors[index];
        ctx.lineWidth = 2.2;
        ctx.setLineDash(index < 2 ? [5, 4] : []);
        ctx.stroke();
        ctx.setLineDash([]);

        const end = curve.points[curve.points.length - 1];

        if (Math.abs(end.y) > 0.005) {
            ctx.beginPath();

            ctx.arc(
                axes.xToPx(end.x),
                axes.yToPx(end.y),
                3.4,
                0,
                Math.PI * 2
            );

            ctx.fillStyle = graphColors[index];
            ctx.fill();
        }
    });

    const legend =
        $("outputLegend") ||
        canvas.parentElement?.querySelector(".curve-legend");

    if (legend) {
        legend.innerHTML = curves.map((curve, index) => {
            const end = curve.points[curve.points.length - 1];

            const label =
                `VGS = ${signed(curve.vgs, 1)} V` +
                (
                    Math.abs(end.y) > 0.005
                        ? ` · ID = ${signed(end.y, 2)} μA`
                        : " · 차단 또는 무전류"
                );

            return `
                <span>
                    <i
                        class="line-swatch"
                        style="background:${graphColors[index]}"
                    ></i>
                    ${label}
                </span>`;
        }).join("");
    }
}

/* 12. 전달 특성 그래프 */
function drawTransferGraph(model) {
    const canvas = $("transferGraph");
    const setup = setupCanvas(canvas);

    if (!setup) return;

    const { ctx, width, height } = setup;

    const points = [];
    let maxAbsY = 0;

    for (let i = 0; i <= 120; i++) {
        const vgs = -2 + 4 * i / 120;

        const id = plotCurrent(
            vgs,
            model.vds,
            model,
            model.type
        );

        points.push({ x: vgs, y: id });
        maxAbsY = Math.max(maxAbsY, Math.abs(id));
    }

    maxAbsY = Math.max(1, maxAbsY * 1.2);

    const axes = drawSignedAxes(
        ctx,
        width,
        height,
        maxAbsY,
        "ID (μA)"
    );

    ctx.beginPath();

    points.forEach((point, i) => {
        const x = axes.xToPx(point.x);
        const y = axes.yToPx(point.y);

        if (i === 0) {
            ctx.moveTo(x, y);
        } else {
            ctx.lineTo(x, y);
        }
    });

    ctx.strokeStyle = "#4ade80";
    ctx.lineWidth = 2.8;
    ctx.stroke();

    // 문턱전압 표시선
    const thresholdX = axes.xToPx(model.vth);

    ctx.save();
    ctx.strokeStyle = "#fbbf24";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);

    ctx.beginPath();
    ctx.moveTo(thresholdX, axes.plot.top);
    ctx.lineTo(thresholdX, axes.plot.bottom);
    ctx.stroke();

    ctx.restore();

    // 현재 동작점
    const currentX = axes.xToPx(model.vgs);
    const currentY = axes.yToPx(model.id);

    ctx.beginPath();
    ctx.arc(currentX, currentY, 5, 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.strokeStyle = "#0f172a";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    const legend =
        $("transferLegend") ||
        canvas.parentElement?.querySelector(".curve-legend");

    if (legend) {
        const extraNote = model.state === "zeroBias"
            ? "<span>VDS = 0이므로 채널이 형성되어도 드레인 전류는 0입니다.</span>"
            : model.state === "reverse"
                ? "<span>역방향 드레인 바이어스에서는 이 모델의 전류 계산을 생략합니다.</span>"
                : "";

        legend.innerHTML = `
            <span>
                <i class="line-swatch transfer-swatch"></i>
                전달 특성 · VDS = ${formatVoltage(model.vds)}
            </span>
            <span>
                <i class="dash-swatch"></i>
                문턱전압 VTH = ${formatVoltage(model.vth)}
            </span>
            <span>
                <i class="dot-swatch"></i>
                현재 동작점: (${formatVoltage(model.vgs)}, ${signed(model.id, 2)} μA)
            </span>
            ${extraNote}`;
    }
}

function drawGraphs(model) {
    drawOutputGraph(model);
    drawTransferGraph(model);
}

/* 13. 에너지 밴드 다이어그램 */
// SVG의 y좌표가 작을수록 화면 위쪽(높은 에너지)이다.
// 전체 구조 폭은 유지하되 채널 길이에 따라 Source/Channel/Drain 비율을 조절한다.
const BAND_X_START = 100;
const BAND_X_END = 675;
const BAND_TOTAL_WIDTH = BAND_X_END - BAND_X_START;

// 밴드 다이어그램의 자동 맞춤 설정
const BAND_FIT_CENTER_Y = 220;
const BAND_FIT_MIN_Y = 78;
const BAND_FIT_MAX_Y = 365;
const BAND_FIT_BASE_SCALE = 0.78;

// 채널 길이가 달라지면 중앙 채널 구간의 가로 폭도 달라진다.
// 이 그림은 실제 치수 축척도가 아니라 채널 길이의 상대적 효과를 보여주는 개념도다.
function getBandGeometry(model) {
    const normalizedLength = clamp((model.length - 0.5) / 2.5, 0, 1);
    const channelFraction = 0.42 + 0.20 * normalizedLength;
    const channelWidth = BAND_TOTAL_WIDTH * channelFraction;
    const contactWidth = (BAND_TOTAL_WIDTH - channelWidth) / 2;

    const sourceEnd = BAND_X_START + contactWidth;
    const drainStart = sourceEnd + channelWidth;

    return {
        xStart: BAND_X_START,
        sourceEnd,
        drainStart,
        xEnd: BAND_X_END,
        channelWidth,
        sourceWidth: contactWidth,
        drainWidth: contactWidth,
        channelFraction
    };
}

function smoothStep01(t) {
    const x = clamp(t, 0, 1);
    return x * x * (3 - 2 * x);
}

// 평형 EF: NMOS에서는 N+ 접촉부의 EC 가까이,
// P형 Body에서는 EV < EF < Ei가 되도록 배치한다.
// PMOS의 기준 위치는 N형 웰의 상대적인 에너지 순서를 나타내는 개념적 기준이다.
function getEquilibriumFermiY(model) {
    return model.type === "NMOS" ? 142 : 220;
}

// 내부 PN 접합에 따른 중앙 장벽 형상.
// 접합의 전이 폭도 채널 길이에 맞춰 조금씩 조절한다.
function getJunctionBarrierShape(x, model) {
    const geometry = getBandGeometry(model);
    const transitionWidth = clamp(geometry.channelWidth * 0.13, 22, 48);

    const sourceRise = smoothStep01(
        (x - (geometry.sourceEnd - transitionWidth)) / (2 * transitionWidth)
    );

    const drainFall = 1 - smoothStep01(
        (x - (geometry.drainStart - transitionWidth)) / (2 * transitionWidth)
    );

    return clamp(sourceRise * drainFall, 0, 1);
}

// 도핑 단계가 높아질수록 접합의 built-in potential이 커지는 효과를
// 로그 형태로 단순화해 반영한다. 실제 농도 단위로 보정된 수치는 아니다.
function getBuiltInBarrierHeight(model) {
    const doping = Math.max(1, model.doping);
    return clamp(58 + 5.5 * Math.log(doping), 55, 75);
}

// 산화막 두께가 커질수록 Cox가 작아져 같은 VGS에서 게이트 제어력이 약해진다.
// VTH에도 도핑/산화막 영향이 이미 들어 있으므로, 이를 함께 사용해
// 게이트 전압에 따른 장벽 감소량을 정성적으로 계산한다.
function getGateBarrierReduction(model) {
    const tox = Math.max(0.1, model.tox);
    const relativeCox = 5 / tox;
    const gateCoupling = relativeCox / (relativeCox + 0.35);
    const thresholdRatio = model.effectiveVgs / Math.max(model.vthAbs, 0.1);
    const effectiveGateDrive = thresholdRatio * gateCoupling;

    return smoothStep01(clamp(effectiveGateDrive, 0, 1));
}

function getPinchOffX(model) {
    const geometry = getBandGeometry(model);

    if (!model.currentEnabled || model.state !== "saturation") {
        return geometry.drainStart;
    }

    const ratio = clamp(
        model.overdrive / Math.max(model.effectiveVds, 1e-9),
        0.02,
        0.98
    );

    return geometry.sourceEnd + geometry.channelWidth * ratio;
}

// 외부 VDS에 따른 채널 방향 전위 변화.
// 동적 Channel 폭을 사용하므로 같은 VDS에서 L이 길수록
// 밴드 변화가 더 넓은 구간에 분포하고, 짧을수록 기울기가 가팔라진다.
function getEffectivePotentialAlongBand(x, model) {
    const vd = model.effectiveVds;
    const geometry = getBandGeometry(model);

    if (Math.abs(vd) < 1e-8) return 0;

    // 차단 상태의 역방향 바이어스는 이 모델에서 바디 다이오드를 계산하지 않는다.
    if (!model.channelExists && vd < -1e-8) {
        return 0;
    }

    if (x <= geometry.sourceEnd) return 0;
    if (x >= geometry.drainStart) return vd;

    if (model.state === "saturation" && model.currentEnabled) {
        const pinchX = getPinchOffX(model);

        if (x <= pinchX) {
            const t =
                (x - geometry.sourceEnd) /
                Math.max(pinchX - geometry.sourceEnd, 1e-9);

            return model.overdrive * smoothStep01(t);
        }

        const t =
            (x - pinchX) /
            Math.max(geometry.drainStart - pinchX, 1e-9);

        return model.overdrive +
            (vd - model.overdrive) * smoothStep01(t);
    }

    const t =
        (x - geometry.sourceEnd) /
        Math.max(geometry.channelWidth, 1e-9);

    return vd * smoothStep01(t);
}

// 외부 전압에 의한 밴드 이동 + 내부 접합 장벽.
// EC, Ei, EV에 같은 이동량을 적용해 밴드갭은 유지한다.
function getBandShift(x, model) {
    const potential = getEffectivePotentialAlongBand(x, model);
    const drainShift = model.polarity * potential * 34;

    const barrierHeight = getBuiltInBarrierHeight(model);
    const remainingBarrier =
        barrierHeight * (1 - getGateBarrierReduction(model));

    const barrierDirection = model.type === "NMOS" ? -1 : 1;
    const junctionShift =
        barrierDirection *
        remainingBarrier *
        getJunctionBarrierShape(x, model);

    return drainShift + junctionShift;
}

function makeBandPath(baseY, model, extraOffset = 0) {
    const geometry = getBandGeometry(model);
    const samples = 500;
    const path = [];

    for (let i = 0; i <= samples; i++) {
        const t = i / samples;
        const x = geometry.xStart + (geometry.xEnd - geometry.xStart) * t;
        const y = baseY + getBandShift(x, model) + extraOffset;

        path.push(
            `${i === 0 ? "M" : "L"} ${x.toFixed(2)} ${y.toFixed(3)}`
        );
    }

    return path.join(" ");
}

/* 14. 준페르미 준위 */
function makeHorizontalFermiPath(y) {
    return `M ${BAND_X_START} ${y} L ${BAND_X_END} ${y}`;
}

function getQuasiFermiExtraOffset(x, model) {
    if (!model.currentEnabled || model.state !== "saturation") {
        return 0;
    }

    const geometry = getBandGeometry(model);
    const pinchX = getPinchOffX(model);
    const sigma = clamp((geometry.drainStart - pinchX) * 0.14, 18, 42);
    const distance = x - pinchX;
    const gaussian = Math.exp(-0.5 * Math.pow(distance / sigma, 2));
    const direction = model.type === "NMOS" ? 1 : -1;

    return direction * 8 * gaussian;
}

function makeQuasiFermiPath(baseY, model) {
    const geometry = getBandGeometry(model);
    const samples = 500;
    const path = [];

    for (let i = 0; i <= samples; i++) {
        const t = i / samples;
        const x = geometry.xStart + (geometry.xEnd - geometry.xStart) * t;
        const potential = getEffectivePotentialAlongBand(x, model);

        const y =
            baseY +
            model.polarity * potential * 34 +
            getQuasiFermiExtraOffset(x, model);

        path.push(
            `${i === 0 ? "M" : "L"} ${x.toFixed(2)} ${y.toFixed(3)}`
        );
    }

    return path.join(" ");
}

/* 15. 밴드 다이어그램 갱신 */
function updateBandDiagram(model) {
    const ec = $("ecPath");
    const ei = $("eiPath");
    const ev = $("evPath");
    const ef = $("quasiFermiPath");

    const ecLabel = $("ecLabel");
    const eiLabel = $("eiLabel");
    const evLabel = $("evLabel");
    const efLabel = $("efLabel");

    const vdsArrow = $("bandVdsArrow");
    const geometry = getBandGeometry(model);

    // 영역 폭과 위치: 채널 길이 슬라이더에 따라 Channel 폭을 조절한다.
    const sourceRegion = $("bandSourceRegion");
    const channelRegion = $("bandChannelRegion");
    const drainRegion = $("bandDrainRegion");

    if (sourceRegion) {
        sourceRegion.setAttribute("x", geometry.xStart);
        sourceRegion.setAttribute("width", geometry.sourceWidth);
    }

    if (channelRegion) {
        channelRegion.setAttribute("x", geometry.sourceEnd);
        channelRegion.setAttribute("width", geometry.channelWidth);
    }

    if (drainRegion) {
        drainRegion.setAttribute("x", geometry.drainStart);
        drainRegion.setAttribute("width", geometry.drainWidth);
    }

    // 영역 이름
    const sourceText = $("bandSourceText");
    const channelText = $("bandChannelText");
    const drainText = $("bandDrainText");

    if (sourceText) {
        sourceText.setAttribute(
            "x",
            (geometry.xStart + geometry.sourceEnd) / 2
        );
        sourceText.textContent =
            model.type === "NMOS" ? "N+ SOURCE" : "P+ SOURCE";
    }

    if (channelText) {
        channelText.setAttribute(
            "x",
            (geometry.sourceEnd + geometry.drainStart) / 2
        );
        channelText.textContent =
            model.type === "NMOS"
                ? "P형 BODY / CHANNEL"
                : "N형 BODY / CHANNEL";
    }

    if (drainText) {
        drainText.setAttribute(
            "x",
            (geometry.drainStart + geometry.xEnd) / 2
        );
        drainText.textContent =
            model.type === "NMOS" ? "N+ DRAIN" : "P+ DRAIN";
    }

    // 원래 밴드 좌표
    const ecBase = 112;
    const eiBase = 174;
    const evBase = 236;

    const ecRaw = makeBandPath(ecBase, model);
    const eiRaw = makeBandPath(eiBase, model);
    const evRaw = makeBandPath(evBase, model);

    const equilibrium = Math.abs(model.vds) < 1e-8;
    const fermiBase = getEquilibriumFermiY(model);

    const efRaw = equilibrium
        ? makeHorizontalFermiPath(fermiBase)
        : makeQuasiFermiPath(fermiBase, model);

    // SVG 경로의 Y좌표 추출
    function pathYValues(path) {
        const values = [];

        for (const match of path.matchAll(
            /[ML]\s*[-+]?\d*\.?\d+\s+([-+]?\d*\.?\d+)/g
        )) {
            values.push(Number(match[1]));
        }

        return values;
    }

    // 모든 밴드에 동일한 좌표 변환 적용
    function transformPathY(path, transform) {
        return path.replace(
            /([ML])\s*([-+]?\d*\.?\d+)\s+([-+]?\d*\.?\d+)/g,
            (_match, command, x, y) =>
                `${command} ${x} ${transform(Number(y)).toFixed(3)}`
        );
    }

    const rawY = [
        ...pathYValues(ecRaw),
        ...pathYValues(eiRaw),
        ...pathYValues(evRaw),
        ...pathYValues(efRaw)
    ];

    const rawMin = Math.min(...rawY) - 14;
    const rawMax = Math.max(...rawY) + 14;
    const rawSpan = Math.max(1, rawMax - rawMin);
    const availableHeight = BAND_FIT_MAX_Y - BAND_FIT_MIN_Y;
    const safetyScale = availableHeight / rawSpan;
    const bandScale = Math.min(BAND_FIT_BASE_SCALE, safetyScale);
    const rawCenter = (rawMin + rawMax) / 2;

    const fitY = (y) =>
        BAND_FIT_CENTER_Y + (y - rawCenter) * bandScale;

    const ecPath = transformPathY(ecRaw, fitY);
    const eiPath = transformPathY(eiRaw, fitY);
    const evPath = transformPathY(evRaw, fitY);
    const fermiPath = transformPathY(efRaw, fitY);

    function styleBandPath(element, d, color, width) {
        if (!element) return;

        element.setAttribute("d", d);
        element.setAttribute("stroke", color);
        element.setAttribute("stroke-width", width);
        element.setAttribute("fill", "none");
        element.setAttribute("stroke-linecap", "round");
        element.setAttribute("stroke-linejoin", "round");
    }

    styleBandPath(ec, ecPath, "#60a5fa", "3");
    styleBandPath(ei, eiPath, "#fbbf24", "2.5");
    styleBandPath(ev, evPath, "#f472b6", "3");

    // 평형 EF는 수평, 바이어스가 인가되면 준페르미 준위를 표시한다.
    styleBandPath(ef, fermiPath, "#f8fafc", "2");
    if (ef) ef.setAttribute("stroke-dasharray", "6 4");

    // 오른쪽 라벨 좌표는 그래프 끝점에 맞춘다.
    const labelX = geometry.xEnd + 8;
    const endShift = getBandShift(geometry.xEnd, model);

    const finalEcY = fitY(ecBase + endShift);
    const finalEiY = fitY(eiBase + endShift);
    const finalEvY = fitY(evBase + endShift);

    const finalFermiY = equilibrium
        ? fitY(fermiBase)
        : fitY(
            fermiBase +
            model.polarity *
            getEffectivePotentialAlongBand(geometry.xEnd, model) * 34 +
            getQuasiFermiExtraOffset(geometry.xEnd, model)
        );

    function setBandLabel(element, text, x, y, color) {
        if (!element) return;

        element.textContent = text;
        element.setAttribute("x", x);
        element.setAttribute("y", y);
        element.setAttribute("fill", color);
        element.setAttribute("text-anchor", "start");
        element.setAttribute("font-size", "12");
    }

    setBandLabel(ecLabel, "EC", labelX, finalEcY - 5, "#60a5fa");
    setBandLabel(eiLabel, "Ei", labelX, finalEiY - 5, "#fbbf24");
    setBandLabel(evLabel, "EV", labelX, finalEvY + 13, "#f472b6");

    setBandLabel(
        efLabel,
        equilibrium ? "EF" : (model.type === "NMOS" ? "EFn" : "EFp"),
        labelX,
        finalFermiY + 4,
        "#f8fafc"
    );

    // VDS 방향 화살표
    if (vdsArrow) {
        if (model.currentEnabled) {
            vdsArrow.setAttribute("x1", model.vds > 0 ? "250" : "600");
            vdsArrow.setAttribute("x2", model.vds > 0 ? "600" : "250");
            vdsArrow.setAttribute("y1", "320");
            vdsArrow.setAttribute("y2", "320");
            vdsArrow.setAttribute("visibility", "visible");
            vdsArrow.style.display = "";
        } else {
            vdsArrow.setAttribute("visibility", "hidden");
            vdsArrow.style.display = "none";
        }
    }

    // 현재 모든 조건을 표시하여 어떤 슬라이더가 밴드에 영향을 주는지 확인 가능하게 한다.
    const badge = $("bandVoltageBadge");

    if (badge) {
        badge.textContent =
            `VGS ${formatVoltage(model.vgs)} · ` +
            `VDS ${formatVoltage(model.vds)} · ` +
            `도핑 ${fmt(model.doping, 0)}단계 · ` +
            `tox ${fmt(model.tox, 1)} nm · ` +
            `L ${fmt(model.length, 1)} μm · ` +
            `Fit ${fmt(bandScale, 2)}×`;
    }

    // 설명 문구
    const caption = $("bandCaption");

    if (caption) {
        const dopingText =
            `기판 도핑 단계 ${fmt(model.doping, 0)}에 따라 내부 접합 장벽이 조정되고, `;

        const oxideText =
            `산화막 두께 ${fmt(model.tox, 1)} nm에 따라 게이트 결합 세기가 달라집니다. `;

        const lengthText =
            `채널 길이 ${fmt(model.length, 1)} μm에 따라 Channel 구간의 폭과 전위 변화의 분포가 달라집니다. `;

        if (!model.channelExists && model.effectiveVds < -1e-8) {
            caption.textContent =
                "게이트 전압이 문턱값보다 낮아 채널이 형성되지 않았습니다. " +
                "이 조건에서는 바디와 드레인 사이 PN 접합이 순방향 바이어스될 가능성이 있지만, " +
                "현재 교육용 모델은 바디 다이오드 동작을 계산하지 않습니다. " +
                dopingText + oxideText + lengthText;

        } else if (
            equilibrium &&
            model.type === "NMOS" &&
            Math.abs(model.vgs) < 1e-8
        ) {
            caption.textContent =
                "열평형 상태입니다. N+ Source와 Drain 사이의 P형 Body에는 내부 접합 장벽이 형성됩니다. " +
                "도핑이 높아질수록 장벽이 커지는 경향을 나타내며, EF는 전체 영역에서 수평입니다. " +
                dopingText + oxideText + lengthText;

        } else if (
            equilibrium &&
            model.type === "NMOS" &&
            model.channelExists
        ) {
            caption.textContent =
                "VDS = 0 V이므로 순 드레인 전류는 0입니다. 게이트 전압은 표면 장벽을 낮추지만, " +
                "도핑 증가로 높아진 문턱전압과 두꺼운 산화막으로 약해진 게이트 제어력은 " +
                "같은 VGS에서 장벽 감소량을 줄입니다. EF는 수평입니다. " +
                dopingText + oxideText + lengthText;

        } else if (equilibrium && model.type === "NMOS") {
            caption.textContent =
                "VDS = 0 V의 평형 상태입니다. 게이트 전압이 문턱전압보다 낮아 반전 채널이 형성되지 않았으며, " +
                "Source와 Drain 사이의 내부 접합 장벽이 유지됩니다. EF는 수평입니다. " +
                dopingText + oxideText + lengthText;

        } else if (equilibrium) {
            caption.textContent =
                "VDS = 0 V의 PMOS 평형 상태입니다. P+ Source와 Drain 사이의 N형 웰에서 " +
                "내부 접합에 따른 에너지 밴드 굽힘이 나타납니다. EF는 전체 영역에서 수평입니다. " +
                dopingText + oxideText + lengthText;

        } else if (model.state === "reverse") {
            caption.textContent =
                "반전 채널은 형성되어 있지만 드레인 전압의 극성이 정상 동작 방향과 반대입니다. " +
                "역방향 전류는 이 교육용 모델에서 계산하지 않습니다. " +
                dopingText + oxideText + lengthText;

        } else if (model.state === "saturation") {
            caption.textContent =
                "포화 영역에서는 드레인 쪽 반전 전하가 감소해 핀치오프가 발생합니다. " +
                "채널 내부에서는 전위가 변하고 드레인 측 공핍 영역에서 나머지 전압 차이가 발생합니다. " +
                dopingText + oxideText + lengthText;

        } else if (model.state === "linear") {
            caption.textContent =
                "선형 영역에서는 반전 채널이 소스에서 드레인까지 이어집니다. " +
                "드레인 전압에 따른 전위 변화로 밴드가 채널 방향으로 기울어집니다. " +
                dopingText + oxideText + lengthText;

        } else {
            caption.textContent =
                "현재는 차단 상태입니다. 내부 접합에 따른 장벽이 남아 있으며, " +
                "드레인 전압에 따라 채널 방향의 에너지 분포가 변화합니다. " +
                dopingText + oxideText + lengthText;
        }
    }

    // 기호 설명
    const note = $("bandCarrierNote");

    if (note) {
        if (!model.channelExists && model.effectiveVds < -1e-8) {
            note.textContent =
                "EC: 전도대 하단 · Ei: 진성 준위 · EV: 가전자대 상단. " +
                "현재 조건은 바디-드레인 PN 접합의 순방향 바이어스 가능성이 있어, " +
                "바디 다이오드와 그에 따른 비평형 밴드 분포는 이 교육용 모델에서 계산하지 않습니다.";

        } else if (equilibrium && model.type === "NMOS") {
            note.textContent =
                "EC: 전도대 하단 · Ei: 진성 준위 · EV: 가전자대 상단 · EF: 열평형 페르미 준위. " +
                "N+ 영역에서는 EF가 EC에 가깝고, P형 Body에서는 EV < EF < Ei 관계를 나타냅니다.";

        } else if (equilibrium && model.type === "PMOS") {
            note.textContent =
                "EC: 전도대 하단 · Ei: 진성 준위 · EV: 가전자대 상단 · EF: 열평형 페르미 준위. " +
                "P+ 영역에서는 EF가 EV에 가깝고, N형 Body에서는 Ei < EF < EC 관계를 나타냅니다.";

        } else if (model.type === "NMOS") {
            note.textContent =
                "EC: 전도대 하단 · Ei: 진성 준위 · EV: 가전자대 상단 · " +
                "EFn: 전자 준페르미 준위. 흰색 점선은 비평형 상태의 전자 준페르미 준위를 나타냅니다.";

        } else {
            note.textContent =
                "EC: 전도대 하단 · Ei: 진성 준위 · EV: 가전자대 상단 · " +
                "EFp: 정공 준페르미 준위. 흰색 점선은 비평형 상태의 정공 준페르미 준위를 나타냅니다.";
        }
    }

    // 범례 색상과 실제 밴드 선 색상 일치
    const legend = $("bandSymbolLegend");

    if (legend) {
        const fermiName = equilibrium
            ? "EF"
            : (model.type === "NMOS" ? "EFn" : "EFp");

        const fermiMeaning = equilibrium
            ? "열평형 페르미 준위"
            : (model.type === "NMOS"
                ? "전자 준페르미 준위"
                : "정공 준페르미 준위");

        legend.innerHTML = `
            <span>
                <i style="display:inline-block;width:16px;height:3px;background:#60a5fa;border-radius:2px"></i>
                <strong style="color:#60a5fa">EC</strong>
                <span>전도대 하단</span>
            </span>

            <span>
                <i style="display:inline-block;width:16px;height:3px;background:#fbbf24;border-radius:2px"></i>
                <strong style="color:#fbbf24">Ei</strong>
                <span>진성 준위</span>
            </span>

            <span>
                <i style="display:inline-block;width:16px;height:3px;background:#f472b6;border-radius:2px"></i>
                <strong style="color:#f472b6">EV</strong>
                <span>가전자대 상단</span>
            </span>

            <span>
                <i style="display:inline-block;width:16px;height:0;border-top:2px dashed #f8fafc"></i>
                <strong style="color:#f8fafc">${fermiName}</strong>
                <span>${fermiMeaning}</span>
            </span>`;
    }
}

/* 16. 동작 과정 설명 */
function updateProcessText(model) {
    const type = model.type;
    const carrierName = type === "NMOS" ? "전자" : "정공";
    const gatePolarity =
        type === "NMOS" ? "양의 게이트 전압" : "음의 게이트 전압";

    const titles = [
        "기판과 소스·드레인 형성",
        "게이트 전압 인가",
        "반전 채널 형성",
        "드레인 전압에 따른 전류",
        "선형 영역과 포화 영역"
    ];

    const bodies = [
        type === "NMOS"
            ? "P형 기판에 N+ 소스와 드레인을 형성합니다. 두 영역은 동일한 종류의 도핑 영역이며, P형 기판과의 접합에는 내부 전위 장벽이 형성됩니다."
            : "N형 웰에 P+ 소스와 드레인을 형성합니다. 두 영역은 동일한 종류의 도핑 영역이며, N형 웰과의 접합에는 내부 전위 장벽이 형성됩니다.",

        `${gatePolarity}을 가하면 게이트 아래의 반도체 표면 전위가 변합니다. 게이트 절연막은 직류가 직접 흐르는 것을 막으면서 전기장을 전달합니다.`,

        model.channelExists
            ? `현재 게이트 전압이 문턱 조건을 넘어 ${carrierName} 반전 채널이 형성되었습니다. 채널 형성은 VDS가 0 V인지 여부와 별개로 게이트 전압에 의해 결정됩니다.`
            : `현재 게이트 전압이 문턱 조건에 도달하지 않아 ${carrierName} 반전 채널이 형성되지 않았습니다.`,

        model.state === "zeroBias"
            ? "현재 VDS = 0 V입니다. 채널은 형성되어 있지만 양단의 전위차가 없으므로 순 드레인 전류는 0입니다."
            : model.state === "reverse"
                ? "현재 채널은 형성되어 있지만 VDS의 극성이 정상 동작 방향과 반대입니다. 이 교육용 모델은 정상 방향의 전류만 계산합니다."
                : model.currentEnabled && type === "NMOS"
                    ? "전자는 Source에서 Drain으로 이동합니다. 관습적 전류는 전자 이동과 반대 방향인 Drain에서 Source로 흐릅니다."
                    : model.currentEnabled
                        ? "정공과 관습적 전류는 Source에서 Drain 방향으로 이동합니다."
                        : "반전 채널이 형성되지 않았으므로 정상 채널 전류가 흐르지 않습니다.",

        model.state === "saturation"
            ? "현재는 포화 영역입니다. 드레인 근처의 반전 전하가 감소하여 채널이 가늘어지고 핀치오프가 발생합니다. 포화 영역의 전류에는 채널 길이 변조 효과를 근사적으로 반영합니다."
            : model.state === "linear"
                ? "현재는 선형 영역입니다. 반전 채널이 소스에서 드레인까지 연결되어 있으며 드레인 전압이 증가하면 전류도 증가합니다."
                : model.state === "zeroBias"
                    ? "현재는 채널 형성 상태이지만 VDS가 0 V입니다. 따라서 전류는 0이며 채널은 균일한 형태로 유지됩니다."
                    : model.state === "reverse"
                        ? "드레인 전압의 극성이 정상 동작 방향과 반대인 상태입니다. 이 시뮬레이터의 단순화 모델에서는 역방향 전류를 계산하지 않습니다."
                        : "현재 게이트 전압이 문턱 조건을 넘지 않아 차단 상태입니다."
    ];

    for (let i = 1; i <= 5; i++) {
        const title = $(`process${i}Title`);
        const body = $(`process${i}`);

        if (title) {
            title.textContent = titles[i - 1];
        }

        if (body) {
            body.textContent = bodies[i - 1];
        }
    }

    const summary = $("principleSummary");

    if (summary) {
        summary.textContent =
            `${type}의 핵심은 게이트 전압으로 반전 채널을 형성하고, ` +
            `드레인 전압으로 채널을 따라 전하를 이동시키는 것입니다. ` +
            `현재 VGS=${formatVoltage(model.vgs)}, ` +
            `VDS=${formatVoltage(model.vds)}, ` +
            `VTH=${formatVoltage(model.vth)}입니다. ` +
            `현재 상태는 ${model.region}이며 ID=${signed(model.id, 2)} μA입니다. ` +
            `기판 도핑 단계가 높아지면 이 모델에서는 문턱전압 상승과 이동도 감소를 반영하여 ` +
            `전류가 줄어들 수 있습니다. 채널 형성과 전류 흐름은 서로 다른 조건으로 판단해야 합니다.`;
    }
}

/* 17. 전체 화면 갱신 */
function updateAll() {
    const model = calculateModel();

    updateReadouts(model);
    drawDevice(model);
    updateStructureText(model);
    updateResults(model);
    updateBandDiagram(model);
    updateProcessText(model);

    if (currentStep === 2) {
        requestAnimationFrame(() => {
            drawGraphs(calculateModel());
        });
    }

    return model;
}

/* 18. 페이지 이동 */
function setStep(step) {
    currentStep = clamp(step, 1, 4);

    document.querySelectorAll(".lab-step").forEach(section => {
        section.classList.toggle(
            "active",
            section.id === `step${currentStep}`
        );
    });

    document.querySelectorAll(".step-button").forEach(button => {
        const number = Number(button.dataset.step);

        button.classList.toggle(
            "active",
            number === currentStep
        );

        button.classList.toggle(
            "completed",
            number < currentStep
        );
    });

    if ($("pageCount")) {
        $("pageCount").textContent = `${currentStep} / 4`;
    }

    if ($("prevStepBtn")) {
        $("prevStepBtn").disabled = currentStep === 1;
    }

    if ($("nextStepBtn")) {
        $("nextStepBtn").textContent =
            currentStep === 4 ? "처음으로" : "다음 단계 →";
    }

    if (currentStep === 2) {
        requestAnimationFrame(() => {
            drawGraphs(calculateModel());
        });
    }
}

/* 19. 초기화 */
function resetAll() {
    if (dopingSlider) dopingSlider.value = "5";
    if (oxideSlider) oxideSlider.value = "5";
    if (channelLengthSlider) channelLengthSlider.value = "1";

    setDevice("NMOS", true);
    setStep(1);
}

/* 20. 이벤트 연결 */
$("chooseNMOS")?.addEventListener("click", () => {
    setDevice("NMOS", true);
});

$("choosePMOS")?.addEventListener("click", () => {
    setDevice("PMOS", true);
});

$("startLabBtn")?.addEventListener("click", () => {
    welcomePage?.classList.add("hidden");
    labPage?.classList.remove("hidden");

    setStep(1);
    updateAll();
});

$("homeBtn")?.addEventListener("click", () => {
    labPage?.classList.add("hidden");
    welcomePage?.classList.remove("hidden");
});

[
    gateSlider,
    drainSlider,
    dopingSlider,
    oxideSlider,
    channelLengthSlider
].forEach(slider => {
    slider?.addEventListener("input", updateAll);
    slider?.addEventListener("change", updateAll);
});

$("resetBtn")?.addEventListener("click", resetAll);

document.querySelectorAll(".step-button").forEach(button => {
    button.addEventListener("click", () => {
        setStep(Number(button.dataset.step));
    });
});

$("prevStepBtn")?.addEventListener("click", () => {
    setStep(currentStep - 1);
});

$("nextStepBtn")?.addEventListener("click", () => {
    if (currentStep < 4) {
        setStep(currentStep + 1);
    } else {
        setStep(1);
    }
});

window.addEventListener("resize", () => {
    if (currentStep === 2) {
        requestAnimationFrame(() => {
            drawGraphs(calculateModel());
        });
    }
})

/* 21. 초기 실행 */
setDevice("NMOS", true);
setStep(1);