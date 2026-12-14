/* ============================================================================
   bg.js —— 3D 氛围层
   粒子场（3 层纵深）+ 漂浮线框几何体 + 鼠标视差。
   纪律：不吃鼠标、不承载数据、页面隐藏停帧、DPR≤1.5、减弱动效只渲染静帧。
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, U = OR.U;

  var canvas = document.getElementById('bgCanvas');
  if (!canvas || !window.THREE) return;
  if (U.reduced()) return;

  var renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: false, alpha: true, powerPreference: 'low-power' });
  } catch (e) {
    canvas.style.display = 'none';
    return;
  }
  renderer.setPixelRatio(Math.min(1.5, window.devicePixelRatio || 1));
  renderer.setClearColor(0x000000, 0);

  var scene = new THREE.Scene();
  var camera = new THREE.PerspectiveCamera(58, 1, 0.1, 200);
  camera.position.set(0, 0, 34);

  var clock = new THREE.Clock();
  var mouse = { x: 0, y: 0 }, target = { x: 0, y: 0 };
  var groups = [];
  var shapes = [];

  /* ---- 粒子层 ---- */
  var layers = [
    { n: 560, color: 0x5ce1ff, spread: 56, depth: -20, size: 0.045, op: 0.34 },
    { n: 420, color: 0x8b7cff, spread: 48, depth: -30, size: 0.038, op: 0.26 },
    { n: 300, color: 0xd7f6ff, spread: 36, depth: -40, size: 0.028, op: 0.18 }
  ];
  layers.forEach(function (L) {
    var geo = new THREE.BufferGeometry();
    var pos = new Float32Array(L.n * 3);
    var col = new Float32Array(L.n * 3);
    var base = new THREE.Color(L.color);
    for (var i = 0; i < L.n; i++) {
      pos[i * 3] = (Math.random() - 0.5) * L.spread;
      pos[i * 3 + 1] = (Math.random() - 0.5) * L.spread * 0.58;
      pos[i * 3 + 2] = L.depth + (Math.random() - 0.5) * 8;
      var c = base.clone().offsetHSL(0, 0, (Math.random() - 0.5) * 0.16);
      col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    var mat = new THREE.PointsMaterial({
      size: L.size, vertexColors: true, transparent: true, opacity: L.op,
      depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true
    });
    var pts = new THREE.Points(geo, mat);
    pts.userData.spin = 0.00004 + Math.random() * 0.00005;
    scene.add(pts);
    groups.push(pts);
  });

  /* ---- 漂浮几何体 ---- */
  var geoms = [
    new THREE.IcosahedronGeometry(2.2, 0),
    new THREE.OctahedronGeometry(1.6, 0),
    new THREE.TetrahedronGeometry(1.9, 0)
  ];
  var spots = [
    [-31, 14, -30, 0x5ce1ff], [31, -12, -28, 0x8b7cff], [-29, -16, -38, 0xd7f6ff]
  ];
  geoms.forEach(function (g, i) {
    var mat = new THREE.MeshBasicMaterial({
      color: spots[i][3], wireframe: true, transparent: true, opacity: 0.07,
      depthWrite: false, blending: THREE.AdditiveBlending
    });
    var m = new THREE.Mesh(g, mat);
    m.position.set(spots[i][0], spots[i][1], spots[i][2]);
    m.userData = {
      baseY: spots[i][1], phase: i * 1.7,
      spinX: 0.00022 + i * 0.00006, spinY: 0.00031 + i * 0.00004,
      size: i === 2 ? 1 : 1
    };
    scene.add(m);
    shapes.push(m);
  });

  /* ---- 视差 ---- */
  window.addEventListener('mousemove', function (e) {
    target.x = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
    target.y = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * 2;
  }, { passive: true });

  function resize() {
    var w = window.innerWidth, h = window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(1, h);
    camera.updateProjectionMatrix();
  }
  window.addEventListener('resize', U.debounce(resize, 150));
  resize();

  var running = true;
  var last = 0;
  var interval = 1000 / 45;

  function frame(now) {
    if (!running) return;
    requestAnimationFrame(frame);
    if (now - last < interval) return;
    var dt = Math.min(0.05, clock.getDelta());
    last = now;

    mouse.x += (target.x - mouse.x) * 0.035;
    mouse.y += (target.y - mouse.y) * 0.035;
    camera.position.x = mouse.x * 1.3;
    camera.position.y = -mouse.y * 0.9;
    camera.lookAt(0, 0, -8);

    var t = clock.elapsedTime;
    groups.forEach(function (p) { p.rotation.z += p.userData.spin * 60 * dt; });
    shapes.forEach(function (s, i) {
      s.rotation.x += s.userData.spinX * 60 * dt;
      s.rotation.y += s.userData.spinY * 60 * dt;
      s.position.y = s.userData.baseY + Math.sin(t * 0.22 + s.userData.phase) * 0.75;
    });
    renderer.render(scene, camera);
  }
  requestAnimationFrame(frame);

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { running = false; }
    else if (!running) { running = true; clock.getDelta(); requestAnimationFrame(frame); }
  });

  // WebGL 上下文丢失时退化为 CSS 网格
  canvas.addEventListener('webglcontextlost', function (e) {
    e.preventDefault(); running = false; canvas.style.display = 'none';
  });
})();
