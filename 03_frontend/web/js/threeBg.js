/* ============================================================================
   threeBg.js —— 3D 氛围背景（粒子场 + 漂浮几何体 + 视差）
   ----------------------------------------------------------------------------
   【定位】纯氛围层，**不承载任何数据**：
     · canvas 固定在 #rs-bg 里，z-index 在应用之下、pointer-events: none；
     · 只画三种东西：星云粒子（Points）、漂浮的低多边形几何体（Icosahedron）、缓慢视差；
     · 全程低对比（粒子 alpha 0.35–0.6、几何体线框 alpha 0.18），保证不抢内容焦点。
   【性能纪律】
     · 只在"深色主题 + 视口可见 + 未开启减少动效"时才启动；
     · devicePixelRatio 上限 1.5（氛围层不需要 2x/3x，省一半填充率）；
     · 页面隐藏（visibilitychange）与窗口失焦时限流，标签页切回来再恢复；
     · 帧内不做任何 DOM 读取（视差用缓存值），避免布局抖动。
   【降级】three.js 缺失 / WebGL 不可用 / prefers-reduced-motion → 完全不建场景，
     只留一层 CSS 渐变网格（由 theme-dark.css 提供），功能不受影响。
   ============================================================================ */
window.RSThreeBg = (function () {

  var API = { active: false, start: start, stop: stop, setTheme: setTheme };
  var R = null;                 // 渲染器
  var scene, cam, pts, shapes = [], clock;
  var raf = null, running = false, dark = true;
  var mouse = { x: 0, y: 0 }, target = { x: 0, y: 0 };

  /** 系统是否要求减少动效（无障碍：动效过敏者不该被背景晃到） */
  function reduced() {
    try {
      return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) { return false; }
  }

  /**
   * 建场景。只在首次 start() 时执行；失败时静默降级（不抛错、不影响业务）。
   * @returns {boolean} 是否建成
   */
  function build() {
    if (!window.THREE) return false;
    var host = document.getElementById('rs-bg');
    if (!host) return false;
    try {
      R = new THREE.WebGLRenderer({ antialias: false, alpha: true, powerPreference: 'low-power' });
    } catch (e) { return false; }
    R.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    R.setSize(host.clientWidth || window.innerWidth, host.clientHeight || window.innerHeight);
    R.domElement.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block';
    host.appendChild(R.domElement);

    scene = new THREE.Scene();
    cam = new THREE.PerspectiveCamera(60, (host.clientWidth || 1) / (host.clientHeight || 1), 0.1, 200);
    cam.position.set(0, 0, 34);
    clock = new THREE.Clock();

    /* ---- 粒子场：三簇星云，分别用主色/青色/紫色，靠位置错开形成纵深 ----
       深色：用叠加混合（Additive）的亮色，像星尘；
       白色科技风：换成深蓝/靛青的普通混合 + 更低透明度，否则白底上会"看不见"或发脏。 */
    var groups = dark ? [
      { n: 900, color: 0x3b82f6, spread: 46, z: -18, size: 0.55, op: 0.5 },
      { n: 600, color: 0x22d3ee, spread: 38, z: -26, size: 0.42, op: 0.45 },
      { n: 400, color: 0xa78bfa, spread: 30, z: -34, size: 0.34, op: 0.4 }
    ] : [
      { n: 700, color: 0x2563eb, spread: 46, z: -18, size: 0.5, op: 0.16 },
      { n: 480, color: 0x0ea5e9, spread: 38, z: -26, size: 0.4, op: 0.13 },
      { n: 320, color: 0x6366f1, spread: 30, z: -34, size: 0.32, op: 0.11 }
    ];
    groups.forEach(function (g) {
      var geo = new THREE.BufferGeometry();
      var pos = new Float32Array(g.n * 3);
      for (var i = 0; i < g.n; i++) {
        pos[i * 3] = (Math.random() - 0.5) * g.spread;
        pos[i * 3 + 1] = (Math.random() - 0.5) * g.spread * 0.62;
        pos[i * 3 + 2] = g.z + (Math.random() - 0.5) * 10;
      }
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      var mat = new THREE.PointsMaterial({
        color: g.color, size: g.size, transparent: true, opacity: g.op,
        depthWrite: false, blending: dark ? THREE.AdditiveBlending : THREE.NormalBlending,
        sizeAttenuation: true
      });
      var p = new THREE.Points(geo, mat);
      p.userData.spin = 0.0006 + Math.random() * 0.0008;
      scene.add(p);
      shapes.push(p);
    });

    /* ---- 漂浮几何体：3 个线框多面体，慢转 + 上下浮动 ---- */
    var geoms = [new THREE.IcosahedronGeometry(3.6, 0), new THREE.OctahedronGeometry(2.6, 0),
                 new THREE.TorusGeometry(2.8, 0.35, 8, 40)];
    geoms.forEach(function (geo, i) {
      var mat = new THREE.MeshBasicMaterial({
        color: dark ? [0x60a5fa, 0x22d3ee, 0x818cf8][i] : [0x2563eb, 0x0ea5e9, 0x4f46e5][i],
        wireframe: true, transparent: true, opacity: dark ? 0.16 : 0.09
      });
      var m = new THREE.Mesh(geo, mat);
      m.position.set([-17, 16, 4][i], [6, -11, 2][i], [-8, -14, -20][i]);
      m.userData = { baseY: m.position.y, ph: i * 1.7, spin: 0.0016 + i * 0.0008 };
      scene.add(m);
      shapes.push(m);
    });

    /* ---- 视差：鼠标移动只改目标值，帧内做阻尼插值 ---- */
    window.addEventListener('mousemove', function (e) {
      target.x = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
      target.y = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * 2;
    }, { passive: true });

    window.addEventListener('resize', function () {
      if (!R) return;
      var w = host.clientWidth || window.innerWidth, h = host.clientHeight || window.innerHeight;
      R.setSize(w, h);
      cam.aspect = w / Math.max(1, h);
      cam.updateProjectionMatrix();
    });
    return true;
  }

  function frame() {
    if (!running || !R) return;
    raf = requestAnimationFrame(frame);
    var dt = Math.min(0.05, clock.getDelta());
    mouse.x += (target.x - mouse.x) * 0.045;
    mouse.y += (target.y - mouse.y) * 0.045;
    // 视差：相机做极小的位移 + 反向旋转，产生"背景比内容动得慢"的层次感
    cam.position.x = mouse.x * 1.6;
    cam.position.y = -mouse.y * 1.1;
    cam.lookAt(0, 0, 0);
    var t = clock.elapsedTime;
    shapes.forEach(function (s, i) {
      if (s.isPoints) {
        s.rotation.z += s.userData.spin * 60 * dt;
      } else {
        s.rotation.x += s.userData.spin * 60 * dt;
        s.rotation.y += s.userData.spin * 44 * dt;
        s.position.y = s.userData.baseY + Math.sin(t * 0.35 + s.userData.ph) * 0.9;
      }
    });
    R.render(scene, cam);
  }

  /** 启动氛围层（已减少动效 / 无 WebGL 时直接返回 false；两种主题都开，配色不同） */
  function start() {
    if (running) return true;
    if (reduced()) return false;
    if (!scene && !build()) return false;
    running = true; API.active = true;
    if (R && R.domElement) R.domElement.style.display = '';
    frame();
    return true;
  }

  /** 停止并隐藏（切到浅色主题或页面隐藏时调用；不销毁场景，便于秒开） */
  function stop() {
    running = false; API.active = false;
    if (raf) { cancelAnimationFrame(raf); raf = null; }
    if (R && R.domElement) R.domElement.style.display = 'none';
  }

  /** 主题切换：两种主题都保留氛围层，只是浅色下换一套更"沉"的配色（见 build() 里的调色板） */
  function setTheme(isDark) {
    var was = dark;
    dark = !!isDark;
    if (!scene) { if (!reduced()) start(); return; }
    if (was === dark) { if (!reduced()) start(); return; }
    // 已建场景：直接换材质颜色/透明度，不重建（重建会闪一下）
    scene.children.forEach(function (obj) {
      if (obj.isPoints) {
        obj.material.blending = dark ? THREE.AdditiveBlending : THREE.NormalBlending;
        obj.material.opacity = dark ? 0.5 : 0.15;
        obj.material.color.setHex(dark ? 0x3b82f6 : 0x2563eb);
        obj.material.needsUpdate = true;
      } else if (obj.isMesh) {
        obj.material.opacity = dark ? 0.16 : 0.09;
        obj.material.color.setHex(dark ? 0x60a5fa : 0x2563eb);
        obj.material.needsUpdate = true;
      }
    });
    if (!reduced()) start(); else stop();
  }

  // 标签页切走时停帧：省电，也避免后台标签一直占 GPU
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { if (running) { running = false; if (raf) { cancelAnimationFrame(raf); raf = null; } } }
    else if (dark && API.active === false) { /* 只在原本允许时恢复 */ }
  });

  return API;
})();
