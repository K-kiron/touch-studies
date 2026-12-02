// Sentence selection uses only the visible layout and the measured touch offset.
(function () {
  "use strict";
  const sentences = [
    "We received the request.",
    "The report is ready for review.",
    "Please send feedback by Friday."
  ];
  const calibrationPoints = [[.34, .30], [.66, .65], [.47, .49]];
  const modes = [["nearest", "Nearest sentence"], ["offset", "Personalized offset"], ["core", "Protected cores"]];

  function initAdaptive(root) {
    if (root.dataset.amReady) return;
    root.dataset.amReady = "true";
    root.innerHTML = `
      <div class="am-modes" role="group" aria-label="Touch mapping">
        ${modes.map(([key, label]) => `<button type="button" data-am-mode="${key}" aria-pressed="false">${label}</button>`).join("")}
      </div>
      <div class="am-document">
        <div class="am-heading"><strong>Report handoff</strong><span data-am="result" aria-live="polite"></span></div>
        <div class="am-stage" data-am="stage" role="group" aria-label="Touch a sentence or use the arrow keys to move the touch point. Press Enter to confirm the sentence." tabindex="0">
          <div class="am-lines">
            ${sentences.map((s,i) => `<div class="am-line" data-am-row="${i}"><span class="am-number" aria-hidden="true">0${i+1}</span><span class="am-words">${s}</span></div>`).join("")}
          </div>
          <svg class="am-map" aria-hidden="true"><path data-am="boundaries"></path></svg>
          <svg class="am-markers" aria-hidden="true">
            <path class="am-link" data-am="link"></path>
            <g data-am="estimate"><circle r="6"></circle><path d="M -10 0 H -3 M 3 0 H 10 M 0 -10 V -3 M 0 3 V 10"></path></g>
            <g data-am="raw"><circle class="am-touch-halo" r="9"></circle><circle class="am-touch-dot" r="3.3"></circle></g>
          </svg>
          <div class="am-calibration" data-am="cal-layer" hidden><div data-am="cal-target" class="am-cal-target" aria-hidden="true"><i></i></div></div>
        </div>
        <div class="am-legend"><span><i class="am-key-touch"></i>Touch</span><span><i class="am-key-estimate"></i>Offset estimate</span><span><i class="am-key-edge"></i>Hit boundary</span></div>
      </div>
      <div class="am-tools">
        <div class="am-examples"><span>Replay</span><button type="button" data-am-action="boundary">Boundary touch</button><button type="button" data-am-action="core">Core touch</button></div>
        <button type="button" class="am-start" data-am-action="start">Confirm sentence</button>
      </div>
      <div class="am-feedback" data-am="note" aria-live="polite"></div>
      <div class="am-model">
        <span>Touch offset <strong data-am="model"></strong></span>
        <div><button type="button" data-am-action="calibrate">Calibrate</button><button type="button" data-am-action="example">Use example offset</button><button type="button" data-am-action="neutral">Use zero offset</button></div>
      </div>`;
    const get = key => root.querySelector('[data-am="' + key + '"]');
    const action = key => root.querySelector('[data-am-action="' + key + '"]');
    const stage = get("stage");
    const lines = Array.from(root.querySelectorAll(".am-line"));
    const words = Array.from(root.querySelectorAll(".am-words"));
    const note = get("note");
    let mode = "nearest";
    let source = "sample";
    let offset = {x: 0, y: 0};
    let replay = "boundary";
    let position = {x:.40, y:.5};
    let selected = 0;
    let locked = false;
    let calibration = null;
    let geometry = null;
    let tracking = null;
    const pointers = new Set();

    function measure() {
      const stageRect = stage.getBoundingClientRect();
      if (!stageRect.width || !stageRect.height) return;
      const regions = words.map(el => Array.from(el.getClientRects(), r => ({
        l: r.left - stageRect.left, r: r.right - stageRect.left,
        t: r.top - stageRect.top, b: r.bottom - stageRect.top
      })));
      geometry = {w:stageRect.width, h:stageRect.height, regions};
      const second = regions[1][regions[1].length-1], third = regions[2][0];
      if (source === "sample") {
        // The preset crosses the gap and the outer edge of a core; its size is shown on screen.
        offset = {x:0, y:Math.ceil((third.t - second.b) / 2) + 6};
      }
      if (replay) {
        const x = Math.min(second.r, third.r) - 12;
        const y = replay === "boundary" ? (second.b + third.t) / 2 + 2 : third.t + 3;
        position = {x:Math.max(third.l+4,x)/geometry.w, y:y/geometry.h};
      }
      renderMap();
      render();
    }

    function distance(rect,x,y) {
      const dx = Math.max(0, rect.l-x, x-rect.r);
      const dy = Math.max(0, rect.t-y, y-rect.b);
      return dx*dx + dy*dy;
    }
    function nearest(x,y) {
      let best = Infinity, id = 0;
      geometry.regions.forEach((rects,i) => {
        const d = Math.min(...rects.map(r => distance(r,x,y)));
        if (d < best) {best=d; id=i;}
      });
      return id;
    }
    function coreAt(x,y) {
      return geometry.regions.findIndex(rects => rects.some(r => distance(r,x,y) === 0));
    }
    function decode(x,y) {
      if (mode === "nearest") return nearest(x,y);
      if (mode === "core") {
        const direct = coreAt(x,y);
        if (direct >= 0) return direct;
      }
      return nearest(x-offset.x,y-offset.y);
    }

    // Trace actual hit-test transitions; distant points and wrapped text can produce curved edges.
    function renderMap() {
      if (!geometry) return;
      const {w,h} = geometry;
      let paths = "", previous = new Map();
      const n = Math.ceil(w/9);
      for (let col=0; col<=n; col++) {
        const x = col*w/n, current = new Map();
        let owner = decode(x,0);
        for (let y=3; y<h+3; y+=3) {
          const next = decode(x,Math.min(y,h));
          if (next !== owner) {
            let lo=y-3, hi=Math.min(y,h);
            for (let refine=0; refine<4; refine++) {
              const mid=(lo+hi)/2;
              if (decode(x,mid) === owner) lo=mid; else hi=mid;
            }
            const key=owner+"/"+next, p={x,y:(lo+hi)/2}, before=previous.get(key);
            if (before) paths += "M"+before.x.toFixed(1)+" "+before.y.toFixed(1)+"L"+p.x.toFixed(1)+" "+p.y.toFixed(1);
            current.set(key,p);
          }
          owner=next;
        }
        previous=current;
      }
      get("boundaries").setAttribute("d",paths);
    }

    function setModelLabel() {
      const axis = (v,neg,pos) => Math.abs(Math.round(v)) + " px " + (v<0?neg:pos);
      const parts = [];
      if (Math.round(offset.x)) parts.push(axis(offset.x,"left","right"));
      if (Math.round(offset.y)) parts.push(axis(offset.y,"up","down"));
      const who = source === "sample" ? "Example" : source === "measured" ? "Measured" : "Uncalibrated";
      get("model").textContent = who + " · " + (parts.join(", ") || "0 px");
    }
    function render() {
      if (!geometry || calibration) return;
      const x=position.x*geometry.w, y=position.y*geometry.h;
      if (!locked) selected=decode(x,y);
      const estimated=mode!=="nearest" && (offset.x!==0 || offset.y!==0);
      root.dataset.amMapping=mode;
      root.dataset.amSelected=String(selected+1);
      root.dataset.amState=locked?"editing":"preview";
      root.querySelectorAll("[data-am-mode]").forEach(b => b.setAttribute("aria-pressed",String(b.dataset.amMode===mode)));
      lines.forEach((row,i) => row.classList.toggle("am-selected",i===selected));
      get("raw").setAttribute("transform","translate("+x+" "+y+")");
      get("estimate").style.display=estimated?"":"none";
      get("estimate").setAttribute("transform","translate("+(x-offset.x)+" "+(y-offset.y)+")");
      get("link").setAttribute("d",estimated?"M"+x+" "+y+"l"+(-offset.x)+" "+(-offset.y):"");
      const status=(locked?"Confirmed":"Preview") + " · sentence " + (selected+1);
      if (get("result").textContent!==status) get("result").textContent=status;
      action("start").textContent=locked?"Select again":"Confirm sentence";
      const coreHeld = mode==="core" && coreAt(x,y)===selected && nearest(x-offset.x,y-offset.y)!==selected;
      const intent = replay==="boundary"?"Boundary example · aim for sentence 2. ":replay==="core"?"Core example · aim for sentence 3. ":"";
      const msg = locked ? "The insertion point is at the end of sentence " + (selected+1) + "."
        : coreHeld ? intent+"The protected core keeps sentence " + (selected+1) + "."
        : replay ? intent+"Switch mappings to compare the same touch."
        : "Tap again to adjust the selection, or confirm the sentence.";
      if (note.textContent!==msg) note.textContent=msg;
      setModelLabel();
    }
    function endCalibration() {
      calibration=null;
      root.dataset.amCalibrating="false";
      get("cal-layer").hidden=true;
      root.querySelectorAll("[data-am-mode], [data-am-action]").forEach(b => b.disabled=false);
      action("calibrate").textContent="Calibrate";
    }
    function showTarget(retry) {
      const idx=calibration.length, point=calibrationPoints[idx], target=get("cal-target");
      target.style.left=(point[0]*100)+"%";
      target.style.top=(point[1]*100)+"%";
      get("result").textContent="Calibration · "+(idx+1)+" of 3";
      note.textContent=retry?"Touch closer to the centre and try again.":"Tap the centre of each cross in your normal grip.";
    }
    function calibrate() {
      if (calibration) {endCalibration();render();return;}
      locked=false;
      calibration=[];
      root.dataset.amCalibrating="true";
      root.dataset.amState="calibrating";
      get("cal-layer").hidden=false;
      root.querySelectorAll("[data-am-mode], [data-am-action]").forEach(b => b.disabled=b!==action("calibrate"));
      action("calibrate").textContent="Cancel calibration";
      action("calibrate").focus({preventScroll:true});
      showTarget(false);
    }
    function recordCalibration(x,y) {
      const point=calibrationPoints[calibration.length];
      const dx=x-point[0]*geometry.w, dy=y-point[1]*geometry.h;
      if (Math.hypot(dx,dy)>38) {showTarget(true);return;}
      calibration.push({x:dx,y:dy});
      if (calibration.length<calibrationPoints.length) {showTarget(false);return;}
      const middle=axis=>calibration.map(p=>p[axis]).sort((a,b)=>a-b)[1];
      offset={x:Math.round(middle("x")), y:Math.round(middle("y"))};
      source="measured";replay=null;mode="core";
      endCalibration();measure();
      note.textContent="Calibration saved for this visit. Try touching a sentence.";
    }
    function freeTouch(x,y) {
      replay=null;
      position={x:Math.max(0,Math.min(1,x/geometry.w)),y:Math.max(0,Math.min(1,y/geometry.h))};
      render();
    }
    stage.addEventListener("pointerdown",event => {
      if (!geometry || event.button!==0) return;
      const rect=stage.getBoundingClientRect(), x=event.clientX-rect.left,y=event.clientY-rect.top;
      stage.setPointerCapture(event.pointerId);
      pointers.add(event.pointerId);
      if (calibration) {recordCalibration(x,y);return;}
      if (pointers.size===2 && !locked) {locked=true;tracking=null;render();return;}
      if (locked || pointers.size>1) return;
      tracking=event.pointerId;
      freeTouch(x,y);
    });
    stage.addEventListener("pointermove",event => {
      if (event.pointerId!==tracking || locked || calibration) return;
      const r=stage.getBoundingClientRect();
      freeTouch(event.clientX-r.left,event.clientY-r.top);
    });
    function release(event) {
      pointers.delete(event.pointerId);
      if (tracking===event.pointerId) tracking=null;
    }
    ["pointerup","pointercancel","lostpointercapture"].forEach(type=>stage.addEventListener(type,release));
    stage.addEventListener("keydown",e => {
      if (!geometry || calibration) return;
      if (e.key==="Enter" || e.key===" ") {e.preventDefault();locked=!locked;render();return;}
      const steps={ArrowUp:[0,-1],ArrowDown:[0,1],ArrowLeft:[-1,0],ArrowRight:[1,0]};
      if (!locked && steps[e.key]) {
        e.preventDefault();
        const p=steps[e.key], step=e.shiftKey?12:3;
        freeTouch(position.x*geometry.w+p[0]*step,position.y*geometry.h+p[1]*step);
      }
    });
    root.addEventListener("click",e=>{
      const button=e.target.closest("button");
      if (!button || !root.contains(button) || button.disabled) return;
      if (button.dataset.amMode) {
        locked=false;mode=button.dataset.amMode;renderMap();render();return;
      }
      switch(button.dataset.amAction) {
        case "boundary": case "core":
          locked=false;replay=button.dataset.amAction;measure();break;
        case "example":
          locked=false;source="sample";measure();break;
        case "start": locked=!locked;render();break;
        case "calibrate": calibrate();break;
        case "neutral":
          locked=false;source="generic";replay=null;offset={x:0,y:0};measure();break;
      }
    });
    root.addEventListener("keydown", e=>{
      if (calibration && e.key==="Escape") {
        e.preventDefault();endCalibration();render();action("calibrate").focus();
      }
    });
    new ResizeObserver(measure).observe(stage);
    if (document.fonts) document.fonts.ready.then(measure);
    measure();
  }
  window.initAdaptive=initAdaptive;
})();
