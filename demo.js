/* Runs the global planners from reactive_autonomous_nav in the browser.
   The modules are fetched from GitHub and executed unmodified; only rclpy and
   the message packages are stubbed, exactly as bench/rig.py does offline. */
(function () {
  "use strict";

  /* Whether a section has gone out of reach. Every loop below keeps scheduling
     itself -- that is how it notices it has come back -- and does no work while
     its own section is off screen.

     The IntersectionObserver at the bottom of this file only ever gated the
     *boot*: once a demo had started it stepped its controller and redrew its
     canvas for the rest of the visit, whether or not anyone could see it.
     Measured with the runtimes actually running, at the very bottom of the
     page with nothing on screen, frames were still 500 ms apart -- the same as
     standing on a demo. Four sections' worth of Python was running for a
     reader looking at the reference block.

     200px of margin, so a section is already going by the time it is read. */
  var asleep = (function () {
    if (!window.IntersectionObserver) return function () { return false; };
    var gone = Object.create(null), watched = Object.create(null);
    var io = new IntersectionObserver(function (es) {
      for (var i = 0; i < es.length; i++) gone[es[i].target.id] = !es[i].isIntersecting;
    }, { rootMargin: "200px" });
    return function (id) {
      if (!watched[id]) {
        var el = document.getElementById(id);
        if (!el) return false;                 // no section, nothing to gate
        watched[id] = true; io.observe(el);
        return false;                          // before the observer first reports
      }
      return gone[id] === true;
    };
  })();


  /* Every canvas on this page was authored with a fixed backing store -- 1204
     wide for three of them -- and then scaled by CSS to whatever the column
     gave it. On a desktop that is roughly 1:1 and nobody notices. On a phone
     the column is 350px, so the scale is 0.29: an 11px label lands at three
     pixels, a robot drawn at radius 6 lands at under two, and the whole demo
     reads as an empty box with a couple of bars in it.

     The backing store follows the element now. Drawing happens in CSS pixels
     -- setTransform absorbs the device ratio, so retina gets real pixels
     without any of the geometry below having to know -- and the simulated
     world, which every renderer derives from these dimensions, gets coarser
     on a small screen rather than smaller. Fewer cells, all of them visible,
     which is the right trade.

     Called once before each demo initialises. It deliberately does not react
     to resize: the world, its costmap and any in-flight plan are built from
     these numbers, and rebuilding all of that under a rotating phone is a lot
     of risk for a case a reload already handles. */
  function fitCanvas(cv, wideAspect, narrowAspect) {
    /* A missing canvas is an answer, not a crash. Four of the five demos
       below already read it that way -- `if (!cvX) return { start: noop }`
       on the line after the call -- but the guard could never fire, because
       this dereferenced the element first and threw on the way to it. A page
       that drops a section takes its canvas with it, and should cost that
       section and nothing else. */
    if (!cv) return null;
    var w = Math.max(280, Math.round(cv.getBoundingClientRect().width));
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var h = Math.round(w * (w < 640 ? narrowAspect : wideAspect));
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
    cv._w = w;                       // CSS pixels: the space everything draws in
    cv._h = h;
    cv._narrow = w < 640;
    cv.getContext("2d").setTransform(dpr, 0, 0, dpr, 0, 0);
    return cv;
  }

  var REPO = "abdu7rahman/reactive_autonomous_nav";
  var BRANCHES = ["main", "feat/complete-planners"];   // fallback if main moves
  var MODULES = {
    astar:      { file: "astar_planner.py",      cls: "AStarPlannerNode",      call: "_astar" },
    theta_star: { file: "theta_star_planner.py", cls: "ThetaStarPlannerNode",  call: "_theta_star" },
    rrt:        { file: "rrt_planner.py",        cls: "RRTPlannerNode",        call: "_rrt" },
    // SE2 planners: they carry a heading and a 0.22 m turning radius, so they
    // are given the start and goal in world coordinates rather than cells
    smac:       { file: "smac_planner.py",       cls: "SmacPlannerNode",       call: "_hybrid_astar", se2: true },
    hybrid:     { file: "rrt_smac_hybrid_planner.py", cls: "HybridRRTSMACPlannerNode", call: "_plan_hybrid_unified", se2: true }
  };
  // The arm's detector comes from a different repo, and it ships a headless
  // harness -- tests/harness.py loads the node with ROS stubbed and tests/
  // scene.py builds synthetic RealSense frames. Both are laid into the Pyodide
  // filesystem at their repo paths so they import unmodified.
  var ARM = {
    repo: "abdu7rahman/motion-replanning-ur12e",
    branch: "main",
    files: ["tests/harness.py", "tests/scene.py",
            "reactive_replanning_ur12e/reactive_replanning.py"]
  };
  /* The predictive replanner from the same repo. Pure numpy -- predict.py and
     replan.py reach only into ur12e.py -- so unlike the cell simulation beside
     it there is no MuJoCo to stand up, and the three modules run here as they
     run on the robot. */
  var FORESEE = {
    repo: "abdu7rahman/motion-replanning-ur12e",
    branch: "main",
    files: ["predictive_replanning/ur12e.py",
            "predictive_replanning/predict.py",
            "predictive_replanning/replan.py"],
    // The robot's geometry, which is not this repository's to fetch from
    // GitHub: it is Universal Robots' and Robotiq's, baked out of the pinned
    // descriptions by tools/bake_arm.py and served from here.
    mesh: "assets/ur12e.json"
  };
  var HINTS = {
    astar: "8-connected grid search, octile heuristic. Expands in cost order.",
    theta_star: "Any-angle. Parents are rewired whenever line of sight allows, so paths cut diagonally instead of following the grid.",
    rrt: "Sampling. Grows a tree toward random draws with a goal bias; the result is smoothed afterwards.",
    smac: "Hybrid A* over an SE2 lattice. Every expansion is an arc the robot can actually drive, so the path obeys a 0.22 m turning radius instead of cutting a grid corner.",
    hybrid: "RRT that expands with the same motion primitives, then tries an analytic connect to the goal whenever one is close enough to be worth checking. “Explored” is its tree."
  };

  var COLS = 96, ROWS = 64;
  var grid = new Uint8Array(COLS * ROWS);
  var start = { r: 6, c: 6 }, goal = { r: ROWS - 7, c: COLS - 7 };
  var planner = "astar", tool = "wall";
  var pyodide = null, ready = false, running = false;
  var result = null, replay = 0, raf = null, showExplored = true;

  var cv = fitCanvas(document.getElementById("map"), 640 / 960, 0.85),
      ctx = cv.getContext("2d");
  var logEl = document.getElementById("log");
  var runBtn = document.getElementById("run"), runLabel = document.getElementById("run-label");

  function log(msg, cls) {
    var line = (cls === "err" ? "!! " : cls === "ok" ? " > " : "   ") + msg;
    logEl.textContent += "\n" + line;
    logEl.scrollTop = logEl.scrollHeight;
  }

  /* ---------- map presets ------------------------------------------- */
  function clearMap() { grid.fill(0); }
  function border() {
    for (var c = 0; c < COLS; c++) { grid[c] = 1; grid[(ROWS - 1) * COLS + c] = 1; }
    for (var r = 0; r < ROWS; r++) { grid[r * COLS] = 1; grid[r * COLS + COLS - 1] = 1; }
  }
  function rect(r0, c0, h, w) {
    for (var r = r0; r < r0 + h; r++)
      for (var c = c0; c < c0 + w; c++)
        if (r > 0 && c > 0 && r < ROWS - 1 && c < COLS - 1) grid[r * COLS + c] = 1;
  }
  var PRESETS = {
    clear: function () { clearMap(); border(); },
    rooms: function () {
      clearMap(); border();
      [16, 32, 48].forEach(function (y, i) {
        rect(y, 1, 2, COLS - 2);
        rect(y, 12 + i * 24, 2, 14);           // doorway
        for (var c = 12 + i * 24; c < 26 + i * 24; c++) grid[y * COLS + c] = grid[(y + 1) * COLS + c] = 0;
      });
      rect(1, 60, ROWS - 2, 2);
      for (var r = 24; r < 40; r++) grid[r * COLS + 60] = grid[r * COLS + 61] = 0;
    },
    maze: function () {
      clearMap(); border();
      for (var r = 4; r < ROWS - 4; r += 8)
        for (var c = 4; c < COLS - 4; c += 8) {
          var d = (r * 7919 + c * 104729) % 4;
          if (d === 0) rect(r, c, 8, 2);
          else if (d === 1) rect(r, c, 2, 8);
          else if (d === 2) { rect(r, c, 6, 2); rect(r, c, 2, 6); }
        }
    },
    scatter: function () {
      clearMap(); border();
      var s = 1;
      function rnd() { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; }
      for (var i = 0; i < 46; i++) rect(2 + Math.floor(rnd() * (ROWS - 10)),
                                        2 + Math.floor(rnd() * (COLS - 10)),
                                        2 + Math.floor(rnd() * 5), 2 + Math.floor(rnd() * 7));
    }
  };

  /* ---------- rendering --------------------------------------------- */
  var CS = cv._w / COLS;
  var css = getComputedStyle(document.documentElement);
  function tok(n, fb) { return (css.getPropertyValue(n) || fb).trim(); }
  var C = {
    paper: tok("--paper", "#f4f2ed"), rule: tok("--rule", "#d9d4c8"),
    ink: tok("--ink", "#14140f"), signal: tok("--signal", "#b4380f"),
    accent: tok("--accent", "#00897b"), mut: tok("--ink-3", "#6e6a5c")
  };

  function draw() {
    ctx.fillStyle = C.paper;
    ctx.fillRect(0, 0, cv._w, cv._h);

    // drafting grid
    ctx.strokeStyle = C.rule; ctx.globalAlpha = 0.5; ctx.lineWidth = 1;
    ctx.beginPath();
    for (var c = 0; c <= COLS; c += 8) { ctx.moveTo(c * CS + 0.5, 0); ctx.lineTo(c * CS + 0.5, cv._h); }
    for (var r = 0; r <= ROWS; r += 8) { ctx.moveTo(0, r * CS + 0.5); ctx.lineTo(cv._w, r * CS + 0.5); }
    ctx.stroke(); ctx.globalAlpha = 1;

    // walls
    ctx.fillStyle = C.ink;
    for (var i = 0; i < grid.length; i++)
      if (grid[i]) ctx.fillRect((i % COLS) * CS, Math.floor(i / COLS) * CS, CS, CS);

    // explored wavefront, replayed in expansion order
    if (result && showExplored && result.explored) {
      var n = Math.min(replay, result.explored.length);
      for (var k = 0; k < n; k++) {
        var e = result.explored[k], t = k / Math.max(1, result.explored.length);
        ctx.fillStyle = C.accent;
        ctx.globalAlpha = 0.10 + 0.32 * (1 - t);
        ctx.fillRect(e[1] * CS, e[0] * CS, CS, CS);
      }
      ctx.globalAlpha = 1;
    }

    // path, drawn on once the wavefront finishes
    if (result && result.path && result.path.length > 1) {
      var done = !result.explored || replay >= result.explored.length;
      var frac = done ? Math.min(1, (replay - (result.explored ? result.explored.length : 0)) / 60) : 0;
      var upto = Math.max(2, Math.floor(result.path.length * frac));
      ctx.strokeStyle = C.signal; ctx.lineWidth = 3.5;
      ctx.lineJoin = "round"; ctx.lineCap = "round";
      ctx.beginPath();
      for (var p = 0; p < upto; p++) {
        var q = result.path[p], x = q[1] * CS + CS / 2, y = q[0] * CS + CS / 2;
        p ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      }
      ctx.stroke();
      if (planner === "theta_star" && upto > 1) {          // any-angle vertices
        ctx.fillStyle = C.paper; ctx.strokeStyle = C.signal; ctx.lineWidth = 2;
        for (var v = 0; v < upto; v++) {
          ctx.beginPath();
          ctx.arc(result.path[v][1] * CS + CS / 2, result.path[v][0] * CS + CS / 2, 3.2, 0, 6.284);
          ctx.fill(); ctx.stroke();
        }
      }
    }
    marker(start, C.accent, "S");
    marker(goal, C.signal, "G");
  }

  function marker(p, colour, letter) {
    var x = p.c * CS + CS / 2, y = p.r * CS + CS / 2;
    ctx.strokeStyle = colour; ctx.lineWidth = 1.6;
    ctx.beginPath();                                  // drafted crosshair
    ctx.moveTo(x - 11, y); ctx.lineTo(x - 4, y);
    ctx.moveTo(x + 4, y); ctx.lineTo(x + 11, y);
    ctx.moveTo(x, y - 11); ctx.lineTo(x, y - 4);
    ctx.moveTo(x, y + 4); ctx.lineTo(x, y + 11);
    ctx.stroke();
    ctx.beginPath(); ctx.arc(x, y, 6.5, 0, 6.284);
    ctx.fillStyle = colour; ctx.fill();
    ctx.fillStyle = C.paper;
    ctx.font = "600 9px ui-monospace, monospace";
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(letter, x, y + 0.5);
  }

  function animate() {
    if (!result) return;
    var total = (result.explored ? result.explored.length : 0) + 62;
    var stepSize = Math.max(1, Math.ceil((result.explored ? result.explored.length : 1) / 90));
    replay += stepSize;
    draw();
    tick();
    if (replay < total) raf = requestAnimationFrame(animate);
    else { replay = total; draw(); }
  }

  function tick() {
    if (!result) return;
    var seen = Math.min(replay, result.explored ? result.explored.length : 0);
    document.getElementById("s-exp").textContent = seen.toLocaleString();
    if (replay >= (result.explored ? result.explored.length : 0)) {
      document.getElementById("s-len").textContent = result.path ? result.path.length.toLocaleString() : "no path";
      document.getElementById("s-ms").textContent = result.ms.toFixed(1) + " ms";
    }
  }

  /* ---------- python ------------------------------------------------ */
  var BOOTSTRAP = [
    "import sys, types, io, contextlib, time",
    "def _mod(name, **attrs):",
    "    m = types.ModuleType(name)",
    "    for k, v in attrs.items(): setattr(m, k, v)",
    "    sys.modules[name] = m",
    "    if '.' in name:",
    "        p, c = name.rsplit('.', 1)",
    "        if p in sys.modules: setattr(sys.modules[p], c, m)",
    "    return m",
    "class _Meta(type):",
    "    def __getattr__(cls, n): return 0",
    "class Any(metaclass=_Meta):",
    "    def __init__(self, *a, **k): pass",
    "    def __getattr__(self, n): return Any()",
    "    def __call__(self, *a, **k): return Any()",
    "_mod('rclpy', init=lambda *a, **k: None, spin=lambda *a, **k: None, shutdown=lambda *a, **k: None, ok=lambda *a, **k: True)",
    "_mod('rclpy.time', Time=Any); _mod('rclpy.duration', Duration=Any)",
    "_mod('rclpy.node', Node=type('Node', (), {'__init__': lambda s, *a, **k: None}))",
    "_mod('rclpy.qos', QoSProfile=Any, DurabilityPolicy=Any, ReliabilityPolicy=Any)",
    "_mod('rclpy.callback_groups', ReentrantCallbackGroup=Any)",
    "_mod('rclpy.executors', MultiThreadedExecutor=Any)",
    "_mod('tf2_ros', TransformListener=Any, Buffer=Any)",
    "for _n, _s in (('nav_msgs', ()), ('nav_msgs.msg', ('OccupancyGrid','Path','Odometry')),",
    "               ('geometry_msgs', ()), ('geometry_msgs.msg', ('PoseStamped','Point','Twist','Pose','Quaternion')),",
    "               ('std_msgs', ()), ('std_msgs.msg', ('String','ColorRGBA','Header')),",
    "               ('visualization_msgs', ()), ('visualization_msgs.msg', ('Marker','MarkerArray')),",
    "               ('builtin_interfaces', ()), ('builtin_interfaces.msg', ('Time',))):",
    "    _m = _mod(_n)",
    "    for _x in _s: setattr(_m, _x, Any)",
    "class Vec3:",
    "    def __init__(self, *a, **k): self.x = self.y = self.z = 0.0",
    "class Twist:",
    "    # Real fields. Any() hands back a fresh mock on every attribute read, so",
    "    # a node that writes cmd.linear.x and a caller that reads it back get two",
    "    # different objects and the command is silently lost.",
    "    def __init__(self, *a, **k): self.linear, self.angular = Vec3(), Vec3()",
    "sys.modules['geometry_msgs.msg'].Twist = Twist",
    "sys.modules['geometry_msgs.msg'].Vector3 = Vec3",
    "_LOADED = {}",
    "_SRC = {}",
    "def load_module(name, src):",
    "    m = types.ModuleType(name)",
    "    with contextlib.redirect_stdout(io.StringIO()):",
    "        exec(compile(src, name, 'exec'), m.__dict__)",
    "    sys.modules[name] = m; _LOADED[name] = m; _SRC[name] = src",
    "    return [k for k in dir(m) if k.endswith('Node')]",
    "def _wire(node, g, h, w):",
    "    import numpy as np",
    "    node.global_data = g",
    "    node.global_info = types.SimpleNamespace(resolution=0.05, width=w, height=h)",
    "    node.global_origin = (0.0, 0.0)",
    "    node.local_data = None; node.local_info = None; node.local_origin = (0.0, 0.0)",
    "    node.odom_to_map = None; node.current_path = None",
    "    node.get_logger = lambda: types.SimpleNamespace(info=lambda *a, **k: None, warn=lambda *a, **k: None, error=lambda *a, **k: None)",
    "    # nanoseconds feeds the controllers' tick-rate and dt bookkeeping. 0 is",
    "    # what the repository's own bench rig hands them, and it keeps MPPI on",
    "    # its nominal dt, which is the simulated step the race gives it anyway.",
    "    stamp = types.SimpleNamespace(nanoseconds=0, to_msg=lambda: types.SimpleNamespace(sec=0, nanosec=0))",
    "    node.get_clock = lambda: types.SimpleNamespace(now=lambda: stamp)",
    "    return node",
    "def run(kind, mod_name, cls_name, flat, h, w, sr, sc, gr, gc):",
    "    import numpy as np",
    "    g = np.array(flat, dtype=np.int16).reshape(h, w) * 254",
    "    m = _LOADED[mod_name]; cls = getattr(m, cls_name)",
    "    node = _wire(object.__new__(cls), g, h, w)",
    "    for k, v in (('max_iter', 20000), ('step_size', 0.3), ('goal_bias', 0.15), ('goal_reach_dist', 0.2)):",
    "        setattr(node, k, v)",
    "    t0 = time.perf_counter()",
    "    if kind == 'rrt':",
    "        out = {}",
    "        node._publish_tree = lambda ns: out.__setitem__('tree', [(n.x, n.y) for n in ns])",
    "        node._publish_path = lambda p: out.__setitem__('path', [(float(a), float(b)) for a, b in p])",
    "        node._get_robot_pose = lambda: ((sc + 0.5) * 0.05, (sr + 0.5) * 0.05)",
    "        import random as _r; _r.seed(7)",
    "        node._plan(types.SimpleNamespace(pose=types.SimpleNamespace(position=types.SimpleNamespace(",
    "            x=(gc + 0.5) * 0.05, y=(gr + 0.5) * 0.05))))",
    "        ms = (time.perf_counter() - t0) * 1000.0",
    "        w2g = lambda p: [int(p[1] / 0.05), int(p[0] / 0.05)]",
    "        path = [w2g(p) for p in out.get('path', [])]",
    "        expl = [w2g(p) for p in out.get('tree', [])]",
    "    elif kind in ('smac', 'hybrid'):",
    "        sw = ((sc + 0.5) * 0.05, (sr + 0.5) * 0.05)",
    "        gw = ((gc + 0.5) * 0.05, (gr + 0.5) * 0.05)",
    "        import random as _r; _r.seed(7)",
    "        # _plan_hybrid_unified publishes its RRT tree through _publish_tree,",
    "        # which needs the publisher __init__ makes. Caught here instead, and",
    "        # drawn as the explored set the way the RRT's own tree is.",
    "        tree = []",
    "        node._publish_tree = lambda ns: tree.extend((n.x, n.y) for n in ns)",
    "        fn = node._hybrid_astar if kind == 'smac' else node._plan_hybrid_unified",
    "        out = (fn((sw[0], sw[1], 0.0), (gw[0], gw[1], 0.0)) if kind == 'smac'",
    "               else fn(sw[0], sw[1], 0.0, gw[0], gw[1], 0.0))",
    "        ms = (time.perf_counter() - t0) * 1000.0",
    "        # _hybrid_astar returns (path, explored) -- the world-frame centre of",
    "        # every lattice node it popped. _plan_hybrid_unified returns the path",
    "        # alone, and its tree comes from the catch above.",
    "        pts = out[0] if isinstance(out, tuple) else out",
    "        seen = out[1] if (isinstance(out, tuple) and len(out) > 1) else tree",
    "        w2g = lambda p: [int(p[1] / 0.05), int(p[0] / 0.05)]",
    "        path = [w2g(p) for p in (pts or [])]",
    "        expl = [w2g(p) for p in (seen or [])]",
    "    else:",
    "        res = getattr(node, '_astar' if kind == 'astar' else '_theta_star')((sr, sc), (gr, gc))",
    "        ms = (time.perf_counter() - t0) * 1000.0",
    "        p, e = res",
    "        path = [[int(a), int(b)] for a, b in (p or [])]",
    "        expl = [[int(a), int(b)] for a, b in (e or [])]",
    "    return [path, expl, ms]",
    "# \u2500\u2500 chain, measured off tests/scene.py \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500",
    "# The second link carries a marker at the forearm and continues to wrist_1,",
    "# so the solve stays a two-link problem while every published link length",
    "# is exactly what the repo's own pose has.",
    "# The browser has no MoveIt, so the pose FK would return at HOME_JOINTS is",
    "# stood in for. Chosen to sit inside the node's own workspace box with both",
    "# derived poses reachable; everything downstream comes from the repo.",
    "HOME_EEF = (-0.48, -0.28, 0.48)",
    "GRIP_MAX = 0.025                # m, the Hand-E's stroke per finger",
    "PICK_DZ, PLACE_DY = -0.25, 0.75          # overwritten from the fetched source",
    "def arm_offsets_from_source(src):",
    "    # declare_parameter('pick_z_offset', -0.25) -- read them rather than",
    "    # copy them, so retuning the node retunes this.",
    "    import ast",
    "    global PICK_DZ, PLACE_DY",
    "    for node in ast.walk(ast.parse(src)):",
    "        if (isinstance(node, ast.Call) and getattr(node.func, 'attr', '') == 'declare_parameter'",
    "                and len(node.args) == 2 and isinstance(node.args[0], ast.Constant)):",
    "            try: val = ast.literal_eval(node.args[1])",
    "            except Exception: continue",
    "            if node.args[0].value == 'pick_z_offset': PICK_DZ = float(val)",
    "            elif node.args[0].value == 'place_y_offset': PLACE_DY = float(val)",
    "    return [PICK_DZ, PLACE_DY]",
    "def arm_waypoints():",
    "    # _build_poses(): pick is home offset in z, place is home offset in y,",
    "    # both keeping the home orientation.",
    "    h = HOME_EEF",
    "    return {'home': h,",
    "            'pick': (h[0], h[1], h[2] + PICK_DZ),",
    "            'place': (h[0], h[1] + PLACE_DY, h[2])}",
    "def _lerp(a, b, t):",
    "    return tuple(a[i] + (b[i] - a[i]) * t for i in range(3))",
    "def _ease(t):",
    "    return t * t * (3.0 - 2.0 * t)",
    "# run_demo()'s cycle, with the dwells it actually takes: the gripper opens and",
    "# closes, and the last leg parks so the baseline can rebuild.",
    "def eef_target(u):",
    "    w = arm_waypoints()",
    "    H, P, Q = w['home'], w['pick'], w['place']",
    "    legs = ((0.00, 0.16, H, P, 'to PICK'), (0.16, 0.24, P, P, 'gripper closing'),",
    "            (0.24, 0.46, P, Q, 'to PLACE'), (0.46, 0.54, Q, Q, 'gripper opening'),",
    "            (0.54, 0.72, Q, H, 'to home'), (0.72, 1.00, H, H, 'parked, baseline rebuilding'))",
    "    for t0, t1, p, q, lbl in legs:",
    "        if t0 <= u < t1:",
    "            return _lerp(p, q, _ease((u - t0) / (t1 - t0))), lbl",
    "    return H, 'parked, baseline rebuilding'",
    "def arm_pose(u):",
    "    tool, leg = eef_target(u)",
    "    return arm_ik(tool), np.array(tool), leg",
    "_UR_NAMES = ('shoulder_link', 'upper_arm_link', 'forearm_link',",
    "             'wrist_1_link', 'wrist_2_link', 'wrist_3_link')",
    "def ur_poses(q, grip=0.0):",
    "    # The ten transforms assets/ur12e.json is baked against: base, the six",
    "    # joint frames, tool0, and a finger each. Orientation as well as",
    "    # position -- returning only the origins is what had the page drawing a",
    "    # stick figure, and a position is half a pose.",
    "    #",
    "    # tool0 is wrist_3 through the flange, backed off the TCP's own offset,",
    "    # which is where the coupler and the Hand-E hang. The fingers are baked",
    "    # closed in that frame, so opening them is a slide along tool0's x, one",
    "    # each way because the right one carries a half turn already.",
    "    import numpy as np",
    "    from predictive_replanning import ur12e",
    "    back = np.eye(4)",
    "    back[2, 3] = -ur12e.TCP_OFFSET_Z",
    "    tool = ur12e.fk_tcp(q) @ back",
    "    jaws = []",
    "    for sgn in (1.0, -1.0):",
    "        slide = np.eye(4)",
    "        slide[0, 3] = sgn * float(grip)",
    "        jaws.append(tool @ slide)",
    "    frames = [np.eye(4)] + list(ur12e.link_frames(q)) + [tool] + jaws",
    "    return [[float(v) for v in T[:3, :4].ravel()] for T in frames]",
    "def arm_ik(tool):",
    "    # The real UR12e. This was a two-link solve in the vertical plane with",
    "    # invented link lengths -- 0.271 and 0.588 against the robot's own",
    "    # 0.6127 and 0.57155 -- which put every joint somewhere the hardware",
    "    # never goes, and then the point cloud, the self-filter and the drawing",
    "    # all agreed with each other about a robot that does not exist.",
    "    #",
    "    # `predictive_replanning.ur12e` is the same module the section below",
    "    # runs, built from the description package's own kinematics file. The",
    "    # solve is full-pose rather than position-only: a position-only step is",
    "    # minimum-norm, so the shoulder does nearly all the work, wrist_3 never",
    "    # moves at all, and the tool arrives tens of degrees off vertical. That",
    "    # repo records it as a modelling error rather than a simplification.",
    "    import numpy as np",
    "    from predictive_replanning import ur12e",
    "    seed = _ARM.get('q')",
    "    if seed is None:",
    "        seed = np.array([0.0, -1.2, 1.4, -1.6, -1.57, 0.0])",
    "    q, _ok, _pe, _re = ur12e.ik_pose(np.asarray(tool, float), ur12e.TOP_DOWN, seed)",
    "    _ARM['q'] = q                         # seeds the next solve, so it articulates",
    "    frames = ur12e.link_frames(q)",
    "    links = {'base_link': np.zeros(3)}",
    "    for name, T in zip(_UR_NAMES, frames):",
    "        links[name] = T[:3, 3].copy()",
    "    links['tool0'] = ur12e.fk_tcp_pos(q)",
    "    return links",
    "_ARM = {}",
    "def arm_write(path, src):",
    "    import os",
    "    d = os.path.dirname(path)",
    "    if d: os.makedirs(d, exist_ok=True)",
    "    open(path, 'w').write(src)",
    "def arm_init(seed):",
    "    # tests/harness.py resolves its package root from __file__ and imports",
    "    # scene as a sibling, so the files are laid out the way the repo lays",
    "    # them out and imported unmodified rather than patched.",
    "    import sys, numpy as np",
    "    if '/rr/tests' not in sys.path: sys.path.insert(0, '/rr/tests')",
    "    import harness, scene",
    "    cls = harness.load_node_class()",
    "    arm_offsets_from_source(open('/rr/reactive_replanning_ur12e/reactive_replanning.py').read())",
    "    rig = harness.Rig(cls)",
    "    n = rig.node",
    "    st = {}",
    "    _colour, _self = n._is_robot_color, n._filter_robot_self",
    "    def colour(rgb):",
    "        st['ws'] = len(rgb)",
    "        m = _colour(rgb)",
    "        st['colour'] = int((~m).sum())",
    "        return m",
    "    def selff(p):",
    "        out = _self(p)",
    "        st['self'] = len(out)",
    "        return out",
    "    n._is_robot_color, n._filter_robot_self = colour, selff",
    "    n._last_obstacle_xyz = None",
    "    _inj = n._inject_obstacle_at_xyz",
    "    def inject(x, y, z, diff):",
    "        n._last_obstacle_xyz = (x, y, z)      # line 525 of the node",
    "        return _inj(x, y, z, diff)",
    "    n._inject_obstacle_at_xyz = inject",
    "    _rm = n._remove_obstacle",
    "    def remove():",
    "        n._last_obstacle_xyz = None",
    "        return _rm()",
    "    n._remove_obstacle = remove",
    "    _ARM.update(rig=rig, n=n, scene=scene, st=st,",
    "                rng=np.random.default_rng(int(seed)))",
    "    # Prime the baseline the way the node does: parked, and parked means one",
    "    # pose, which is the whole reason the swept-volume history exists once",
    "    # it starts moving.",
    "    _set_pose(arm_waypoints()['home'])",
    "    for _ in range(10):",
    "        cam, rgb, _g = scene.build(_ARM['rng'])",
    "        rig.feed(cam, rgb)",
    "    n._executing = True",
    "    return [float(n.DEPTH_MIN), float(n.DEPTH_MAX), int(n.OBSTACLE_THRESHOLD),",
    "            int(n.DEBOUNCE_FRAMES), float(n.CLOUD_THROTTLE),",
    "            int(n._baseline_count or 0), float(n.PREEMPT_DIST),",
    "            int(len(n._arm_pos_history.maxlen and [0] * n._arm_pos_history.maxlen)),",
    "            [[list(scene.LINKS).index(a), list(scene.LINKS).index(b)]",
    "             for a, b in scene.CHAIN], PICK_DZ, PLACE_DY,",
    "            # The camera, from scene.py rather than copied: rows are the",
    "            # optical axes (x right, y down, z forward) in base_link.",
    "            [[float(v) for v in row] for row in scene.R_BASE_FROM_CAM.T],",
    "            [float(v) for v in scene.CAM_POS], [F, CX, CY]]",
    "def _set_pose(tool):",
    "    # One pose, handed to both the renderer and the node's TF, so the point",
    "    # cloud and the self-filter cannot disagree about where the arm is.",
    "    import numpy as np",
    "    a = _ARM; s = a['scene']",
    "    links = arm_ik(tool)",
    "    s.LINKS = links",
    "    a['rig'].node.tf_buffer.links = links",
    "    a['tool'] = np.array(tool)",
    "    return links, np.array(tool)",
    "# Re-fitted after the kinematics were corrected. The real UR12e's elbow",
    "# rises to z = 0.79 where the two-link stand-in reached 0.55, so at the",
    "# old 565 the scene projected 609x629 into a 604x620 plate and clipped.",
    "# Measured over the cycle *and* every detour it can take -- the lift is",
    "# DETOUR_HEIGHT above the higher end and the side step is SIDE_OFFSET",
    "# either way, which is another 200 px of the arm and is the difference",
    "# between a fit that holds and one that only holds while nothing happens.",
    "# 432x598 in 604x620, centred.",
    "F, CX, CY = 380.0, 422.0, 393.0",
    "PLANE_Y = 0.08",
    "WS = ((-1.10, -0.30), (-0.45, 0.55), (0.10, 1.10))",
    "def _project(p):",
    "    z = p[:, 2].copy(); z[z < 1e-3] = 1e-3",
    "    return F * p[:, 0] / z + CX, F * p[:, 1] / z + CY",
    "def arm_unproject(u, v):",
    "    # Where the pixel under the cursor lands in the workspace.",
    "    #",
    "    # This used to meet a fixed y = PLANE_Y and then clamp the result",
    "    # component by component, which is the bug you can feel: clamping moves",
    "    # the point sideways off the view ray, so the hand stops being under",
    "    # the cursor and slides along a wall of the workspace box instead.",
    "    # Two thirds of the plate did that -- 1662 of 2652 sample pixels.",
    "    #",
    "    # Clamping along the ray instead keeps it under the cursor: intersect",
    "    # the box, and take the plane crossing if it falls inside that span,",
    "    # otherwise the nearest end of it. The hand then leaves the plane",
    "    # rather than leaving the cursor, and every pixel that sees the",
    "    # workspace at all places the obstacle exactly where it was pointed.",
    "    # Pixels that see none of it return nothing, which reads as no hand.",
    "    import numpy as np",
    "    s = _ARM['scene']",
    "    o = s.CAM_POS",
    "    d = s.R_BASE_FROM_CAM @ np.array([(u - CX) / F, (v - CY) / F, 1.0])",
    "    lo, hi = 0.0, 1e9                    # slab test against the box",
    "    for i in range(3):",
    "        if abs(d[i]) < 1e-9:",
    "            if not (WS[i][0] <= o[i] <= WS[i][1]): return None",
    "            continue",
    "        a = (WS[i][0] - o[i]) / d[i]",
    "        b = (WS[i][1] - o[i]) / d[i]",
    "        if a > b: a, b = b, a",
    "        lo, hi = max(lo, a), min(hi, b)",
    "    if lo > hi: return None",
    "    t = (PLANE_Y - o[1]) / d[1] if abs(d[1]) > 1e-9 else lo",
    "    return o + min(max(t, lo), hi) * d",
    "# \u2500\u2500 the node's cycle as a queue, so a replan can change it mid-motion \u2500\u2500",
    "TOOL_SPEED = 0.15                # m/s along the tool path",
    "SIDE_OFFSET = 0.18               # m, plan_arc_detour's side step",
    "def _v(p):",
    "    import numpy as np",
    "    return np.array([float(p[0]), float(p[1]), float(p[2])])",
    "def _seg_hits(a, b, c, r):",
    "    # closest approach of segment a->b to sphere centre c",
    "    import numpy as np",
    "    d = b - a; L2 = float(d @ d)",
    "    t = 0.0 if L2 < 1e-12 else float(np.clip((c - a) @ d / L2, 0.0, 1.0))",
    "    return float(np.linalg.norm(c - (a + t * d))) < r",
    "def chase_queue():",
    "    w = arm_waypoints()",
    "    # run_demo(): open, PICK, close, PLACE, open, park while the baseline rebuilds",
    "    return [(w['pick'], 'to PICK', 0.0), (w['pick'], 'gripper closing', 0.8),",
    "            (w['place'], 'to PLACE', 0.0), (w['place'], 'gripper opening', 0.8),",
    "            (w['home'], 'to home', 0.0), (w['home'], 'parked, baseline rebuilding', 2.0)]",
    "def _detour(cur, tgt, sphere, block_r):",
    "    # plan_arc_detour, verbatim in shape: lift over when the motion is",
    "    # horizontal-dominant, step aside when it is vertical. Its cartesian",
    "    # solve is replaced by the same segment test the preempt uses.",
    "    import numpy as np",
    "    c, t = _v(cur), _v(tgt)",
    "    dx, dy, dz = t[0] - c[0], t[1] - c[1], t[2] - c[2]",
    "    horiz = (dx * dx + dy * dy) ** 0.5",
    "    def clear(wps):",
    "        pts = [c] + [_v(p) for p in wps]",
    "        return not any(_seg_hits(pts[i], pts[i + 1], sphere, block_r)",
    "                       for i in range(len(pts) - 1))",
    "    if horiz > 0.05:",
    "        lift = max(c[2], t[2]) + _ARM['n'].DETOUR_HEIGHT",
    "        wps = [(c[0], c[1], lift), (t[0], t[1], lift), tuple(t)]",
    "        return (wps, 'lift %.2f' % lift) if clear(wps) else (None, 'lift blocked')",
    "    for axis, sign in (('y', 1), ('y', -1), ('x', 1), ('x', -1)):",
    "        off = SIDE_OFFSET * sign",
    "        ox, oy = (off, 0.0) if axis == 'x' else (0.0, off)",
    "        wps = [(c[0] + ox, c[1] + oy, c[2]), (t[0] + ox, t[1] + oy, t[2]), tuple(t)]",
    "        if clear(wps):",
    "            return wps, 'side %s%+.2f' % (axis, off)",
    "    return None, 'all detours blocked'",
    "def _grip_state():",
    "    # run_demo()'s gripper, from the leg the queue is on. Open is 1.",
    "    d = _ARM",
    "    leg = d.get('leg', '')",
    "    q = d['queue'][d['qi']] if d.get('queue') else None",
    "    total = float(q[2]) if q else 0.0",
    "    prog = 1.0 if total <= 0 else min(1.0, max(0.0, 1.0 - d['dwell'] / total))",
    "    if leg == 'gripper closing': return 1.0 - prog, prog > 0.55",
    "    if leg == 'to PLACE': return 0.0, True",
    "    if leg == 'gripper opening': return prog, prog < 0.45",
    "    return 1.0, False",
    "def _payload(tip):",
    "    # The thing being moved. It sits at PICK until the gripper closes on it,",
    "    # rides the tool to PLACE, and stays there until the cycle comes round.",
    "    #",
    "    # It rides the tool the renderer drew, not the tool the queue asked for.",
    "    # Those differ whenever the IK clamps -- a detour lifts to DETOUR_HEIGHT,",
    "    # which can be past the two-link reach -- and drawing the box at the",
    "    # commanded pose then leaves it hanging in the air beside the gripper.",
    "    d = _ARM; w = arm_waypoints()",
    "    if 'pay' not in d: d['pay'] = [float(v) for v in w['pick']]",
    "    grip, held = _grip_state()",
    "    if held: d['pay'] = [float(v) for v in tip]",
    "    return d['pay'], float(grip), bool(held)",
    "def chase_reset_motion():",
    "    d = _ARM",
    "    q = chase_queue()",
    "    d.update(queue=q, qi=0, pos=_v(arm_waypoints()['home']), dwell=0.0,",
    "             leg=q[0][1], planned=None, replans=0, phase='executing',",
    "             decel=0.0, detour_note='')",
    "def _planned_path():",
    "    # what execute_trajectory would be watching: the tool waypoints of the",
    "    # motion currently running, from where the tool is to the end of the leg",
    "    d = _ARM",
    "    if d['qi'] >= len(d['queue']): return []",
    "    tgt = d['queue'][d['qi']][0]",
    "    if d.get('detour_wps'):",
    "        pts = [d['pos']] + [_v(p) for p in d['detour_wps']]",
    "    else:",
    "        pts = [d['pos'], _v(tgt)]",
    "    out = []",
    "    import numpy as np",
    "    for i in range(len(pts) - 1):",
    "        a, b = pts[i], pts[i + 1]",
    "        n = max(2, int(np.linalg.norm(b - a) / 0.02))",
    "        out += [a + (b - a) * (j / n) for j in range(n + 1)]",
    "    return out",
    "def chase_advance(dt, sphere):",
    "    # One tick of the executor: watch, cancel, replan, then move.",
    "    import numpy as np",
    "    d = _ARM; n = d['n']",
    "    if 'queue' not in d: chase_reset_motion()",
    "    block_r = n.SPHERE_RADIUS + n.PATH_CLEARANCE",
    "    preempted = ''",
    "",
    "    if d['phase'] == 'decelerating':",
    "        d['decel'] -= dt",
    "        if d['decel'] > 0: return d['leg'], 'cancelled, waiting %.1fs for the arm to stop' % d['decel'], ''",
    "        tgt = d['queue'][d['qi']][0]",
    "        wps, note = _detour(d['pos'], tgt, sphere, block_r) if sphere is not None else (None, 'obstacle gone')",
    "        d['detour_note'] = note",
    "        if wps is None:",
    "            d['detour_wps'] = None",
    "            d['phase'] = 'executing'",
    "            return d['leg'], 'replan found nothing; holding', note",
    "        d['detour_wps'] = wps",
    "        d['replans'] += 1",
    "        d['phase'] = 'executing'",
    "        return d['leg'], 'replanned around it', note",
    "",
    "    if d['dwell'] > 0:",
    "        d['dwell'] -= dt",
    "        return d['leg'], d['leg'], d['detour_note']",
    "",
    "    # A moved obstacle is a new problem, not a continuation of the old one.",
    "    # The node re-injects its collision object once the thing shifts by",
    "    # OBSTACLE_MOVE_EPS, so the recursion cap re-arms on the same threshold --",
    "    # otherwise two detours exhaust the budget and the arm stops reacting",
    "    # while the obstacle is still moving, which is not replanning, it is",
    "    # having replanned.",
    "    import numpy as _np",
    "    if sphere is not None:",
    "        prev = d.get('seen_at')",
    "        if prev is None or float(_np.linalg.norm(sphere - prev)) > n.OBSTACLE_MOVE_EPS:",
    "            d['seen_at'] = sphere.copy()",
    "            d['replans'] = 0",
    "    else:",
    "        d['seen_at'] = None",
    "    # the watch loop: only worth checking once the sphere is real",
    "    if sphere is not None and d['replans'] < n.MAX_REPLAN_DEPTH:",
    "        path = _planned_path()",
    "        if path:",
    "            best = int(np.argmin([float(np.linalg.norm(p - d['pos'])) for p in path]))",
    "            for i in range(best, len(path)):",
    "                if float(np.linalg.norm(sphere - path[i])) < block_r:",
    "                    preempted = 'planned waypoint %d/%d inside clearance' % (i, len(path))",
    "                    break",
    "        if not preempted and float(np.linalg.norm(sphere - d['pos'])) < n.PREEMPT_DIST:",
    "            preempted = 'tool %.0f cm from the obstacle' % (",
    "                float(np.linalg.norm(sphere - d['pos'])) * 100)",
    "    if preempted:",
    "        d['phase'] = 'decelerating'",
    "        d['decel'] = n.DECEL_WAIT",
    "        d['detour_wps'] = None",
    "        return d['leg'], 'PREEMPTED: ' + preempted, ''",
    "",
    "    # Once on a detour, keep watching it. The route the arm is following is",
    "    # what _planned_path returns, so the check above already covers it -- but",
    "    # only while the budget allows, which is why the budget re-arms.",
    "    # move along whatever route is current",
    "    tgt = d['queue'][d['qi']][0]",
    "    route = [_v(p) for p in d['detour_wps']] if d.get('detour_wps') else [_v(tgt)]",
    "    step = TOOL_SPEED * dt",
    "    while step > 1e-9 and route:",
    "        to = route[0] - d['pos']",
    "        dist = float(np.linalg.norm(to))",
    "        if dist <= step:",
    "            d['pos'] = route.pop(0); step -= dist",
    "            if d.get('detour_wps'): d['detour_wps'] = d['detour_wps'][1:] or None",
    "        else:",
    "            d['pos'] = d['pos'] + to * (step / dist); step = 0.0",
    "    if not route and not d.get('detour_wps'):",
    "        d['dwell'] = d['queue'][d['qi']][2]",
    "        d['qi'] = (d['qi'] + 1) % len(d['queue'])",
    "        d['leg'] = d['queue'][d['qi']][1]",
    "        if d['qi'] == 0:",
    "            d['replans'] = 0                    # new cycle, fresh replan budget",
    "            d['pay'] = [float(v) for v in arm_waypoints()['pick']]",
    "    return d['leg'], d['leg'], d['detour_note']",
    "def _proj_path(pts):",
    "    import numpy as np",
    "    if not pts: return []",
    "    u, v = _project(_ARM['scene'].to_camera(np.array(pts)))",
    "    return [[float(a), float(b)] for a, b in zip(u, v)]",
    "def _proj_one(p):",
    "    import numpy as np",
    "    cam = _ARM['scene'].to_camera(np.array([p]))[0]",
    "    u, v = _project(np.array([cam]))",
    "    return [float(u[0]), float(v[0]), float(_ARM['n'].SPHERE_RADIUS / max(1e-3,",
    "            np.linalg.norm(cam)) * F)]",
    "def arm_frame(dt, cur_u, cur_v, radius, keep, hand):",
    "    import numpy as np",
    "    a = _ARM; s, rig, n, st = a['scene'], a['rig'], a['n'], a['st']",
    "    # The sphere the planner avoids is the one the detector injected, not the",
    "    # cursor -- they are not the same point, and the lag between them is the",
    "    # detector's.",
    "    sphere = (np.array(n._last_obstacle_xyz)",
    "              if (n._obstacle_present and n._last_obstacle_xyz is not None) else None)",
    "    leg, state, note = chase_advance(float(dt), sphere)",
    "    links, tool = _set_pose(a['pos'])",
    "    c = arm_unproject(cur_u, cur_v) if hand else None",
    "    st.clear()",
    "    before = len(rig.detections)",
    "    kw = dict(obstacle=(tuple(c), radius)) if c is not None else {}",
    "    cam, rgb, gt = s.build(a['rng'], **kw)",
    "    ms = rig.feed(cam, rgb) * 1000.0",
    "    hit = len(rig.detections) > before",
    "    near, eef = 1e9, 1e9",
    "    if c is not None:",
    "        for A, B in s.CHAIN:",
    "            p0, p1 = links[A], links[B]",
    "            d = p1 - p0; L2_ = float(d @ d)",
    "            t = 0.0 if L2_ < 1e-9 else float(np.clip((c - p0) @ d / L2_, 0.0, 1.0))",
    "            near = min(near, float(np.linalg.norm(c - (p0 + t * d))))",
    "        eef = float(np.linalg.norm(c - links['tool0']))",
    "    idx = np.linspace(0, len(cam) - 1, min(int(keep), len(cam))).astype(int)",
    "    pu, pv = _project(cam[idx])",
    "    col = rgb[idx]",
    "    P = np.array([links[k] for k in links])",
    "    lu, lv = _project(s.to_camera(P))",
    "    det = []",
    "    err = 0.0",
    "    ou = ov = orad = 0.0",
    "    if c is not None:",
    "        cu, cv = _project(s.to_camera(np.array([c])))",
    "        ou, ov = float(cu[0]), float(cv[0])",
    "        orad = float(radius / max(1e-3, np.linalg.norm(s.to_camera(np.array([c]))[0])) * F)",
    "        det = [ou, ov]",
    "        if hit:",
    "            dxyz, _dif = rig.detections[-1]",
    "            du, dv = _project(s.to_camera(np.array([dxyz])))",
    "            det = [float(du[0]), float(dv[0])]",
    "            err = float(np.linalg.norm(dxyz - gt))",
    "    # the payload, the gripper, and how far each joint is from the camera --",
    "    # the renderer needs depth to make a near link thicker than a far one",
    "    pay, grip, held = _payload(links['tool0'])",
    "    # The meshes go where the joints are, with the jaws at the opening the",
    "    # leg is actually commanding. GRIP_MAX is the Hand-E's own stroke.",
    "    a['poses'] = ur_poses(a['q'], grip * GRIP_MAX)",
    "    pcam = s.to_camera(np.array([pay]))",
    "    ppu, ppv = _project(pcam)",
    "    pay_uv = [float(ppu[0]), float(ppv[0]), float(max(1e-3, pcam[0][2]))]",
    "    lcam = s.to_camera(P)",
    "    depth = [float(max(1e-3, z)) for z in lcam[:, 2]]",
    "    return [[float(x) for x in pu], [float(y) for y in pv],",
    "            [int(r) << 16 | int(g) << 8 | int(b) for r, g, b in col],",
    "            ou, ov, orad, bool(hit), det, err,",
    "            (float(near) if c is not None else -1.0), ms,",
    "            int(len(cam)), int(st.get('ws', 0)), int(st.get('colour', 0)),",
    "            int(st.get('self', 0)), int(n._baseline_count or 0),",
    "            int(n._obstacle_streak), bool(n._obstacle_present),",
    "            [[float(x), float(y)] for x, y in zip(lu, lv)],",
    "            (float(eef) if c is not None else -1.0),",
    "            bool(c is not None and hit and eef < n.PREEMPT_DIST), leg,",
    "            state, note, int(a['replans']), _proj_path(_planned_path()),",
    "            (_proj_one(sphere) if sphere is not None else []),",
    "            float(n.SPHERE_RADIUS), pay_uv, grip, held, depth, a['poses']]",
  ].join("\n");

  async function fetchSource(file) {
    for (var i = 0; i < BRANCHES.length; i++) {
      var url = "https://raw.githubusercontent.com/" + REPO + "/" + BRANCHES[i] +
                "/reactive_autonomous_nav/" + file;
      try {
        // no-cache, not no-store: still revalidated on every load, so the page
        // never shows stale code, but a repeat visit can be answered with a 304
        // and no body instead of re-downloading every file.
        var r = await fetch(url, { cache: "no-cache" });
        if (r.ok) { var t = await r.text(); return { text: t, branch: BRANCHES[i], url: url }; }
      } catch (e) { /* try next */ }
    }
    throw new Error("could not fetch " + file);
  }

  /* The predictive replanner's glue. Everything of substance is the repo's:
     ObstacleTracker, time_to_collision and deform_minimal are imported, not
     reimplemented, and the constants below are the ones its own tests use. */
  var FORESEE_PY = [
    "_PR = {}",
    "def _poses(q):",
    "    # ur_poses from the bootstrap: one place builds a pose row. Jaws shut,",
    "    # because this section carries nothing.",
    "    return ur_poses(q, 0.0)",
    "Q_A = (0.0, -1.2, 1.4, -1.6, -1.57, 0.0)",
    "Q_B = (1.1, -1.0, 1.2, -1.5, -1.57, 0.0)",
    "def _leg(q_from, q_to):",
    "    # One leg of the cycle, and everything the page needs to draw it.",
    "    import numpy as np",
    "    from predictive_replanning import ur12e",
    "    from predictive_replanning.replan import nominal_trajectory",
    "    traj, times = nominal_trajectory(np.asarray(q_from, float),",
    "                                     np.asarray(q_to, float), 60, 6.0)",
    "    _PR.update(traj=traj, times=times, active=traj, engaged=False,",
    "               last_depth=0.0, last_replan=-9.0)",
    "    return [[[float(v) for v in ur12e.fk_tcp_pos(q)] for q in traj],",
    "            float(times[-1]), [_poses(q) for q in traj]]",
    "def foresee_init():",
    "    import sys",
    "    import numpy as np",
    "    if '/pr' not in sys.path: sys.path.insert(0, '/pr')",
    "    from predictive_replanning.predict import arm_points, arm_radii",
    "    from predictive_replanning.replan import nominal_trajectory",
    "    _PR.clear()",
    "    _PR.update(trk=None, base_radius=0.09, n_sigma=1.0, clearance=0.02,",
    "               horizon=2.5, sigma_cap=0.20, worse_by=0.03, min_gap=0.35,",
    "               replans=0, deviation=0.0, leg=0)",
    "    leg = _leg(Q_A, Q_B)",
    "    # What the arm sweeps, over both legs rather than one, padded by the",
    "    # fattest link. The camera is framed from this once and then left alone:",
    "    # the cycle repeats between the same two poses, so there is nothing for",
    "    # a re-fit to find, and a camera that re-fits every six seconds lurches.",
    "    swept = np.vstack([arm_points(q)[0]",
    "                       for a, b in ((Q_A, Q_B), (Q_B, Q_A))",
    "                       for q in nominal_trajectory(np.array(a), np.array(b), 20, 6.0)[0]])",
    "    pad = float(arm_radii().max())",
    "    return [leg[0], [float(v) for v in arm_radii()], leg[1],",
    "            [[float(v) - pad for v in swept.min(0)],",
    "             [float(v) + pad for v in swept.max(0)]], leg[2]]",
    "def foresee_advance():",
    "    # The leg is over, so plan the next one from where the arm actually",
    "    # ended up and send it back the other way. Nothing is reset: the replan",
    "    # count and the accumulated deviation carry across, because the point of",
    "    # the section is a plan being repaired while it runs rather than a demo",
    "    # that starts again every six seconds. deform_minimal pins its",
    "    # endpoints, so the arm really is where the last leg said it would be.",
    "    s = _PR",
    "    s['leg'] += 1",
    "    return _leg(s['active'][-1], Q_A if s['leg'] % 2 else Q_B)",
    "def foresee_reset():",
    "    # The button: back to the first leg with the counters cleared.",
    "    _PR.update(trk=None, replans=0, deviation=0.0, leg=0)",
    "    return _leg(Q_A, Q_B)",
    "def foresee_step(ox, oy, oz, dt, t_now):",
    "    import numpy as np",
    "    from predictive_replanning import ur12e",
    "    from predictive_replanning.predict import (ObstacleTracker, arm_points,",
    "                                               time_to_collision)",
    "    from predictive_replanning.replan import deform_minimal",
    "    s = _PR",
    "    obs = np.array([ox, oy, oz], float)",
    "    s['trk'] = ObstacleTracker(obs) if s['trk'] is None else (s['trk'].update(obs, dt) or s['trk'])",
    "    trk = s['trk']",
    "    hs = np.linspace(0.15, s['horizon'], 8)",
    "    centres, _sg = trk.forecast(hs)",
    "    reff = trk.effective_radius(hs, s['base_radius'], s['n_sigma'], sigma_cap=s['sigma_cap'])",
    "    tube = [[float(c[0]), float(c[1]), float(c[2]), float(r)] for c, r in zip(centres, reff)]",
    "    # Everything the arm has already driven is frozen: a plan cannot edit the past.",
    "    lock = int(np.searchsorted(s['times'], t_now))",
    "    ttc, idx, depth = time_to_collision(s['active'], s['times'], t_now, trk,",
    "                                        base_radius=s['base_radius'], n_sigma=s['n_sigma'],",
    "                                        clearance=s['clearance'], horizon=s['horizon'],",
    "                                        sigma_cap=s['sigma_cap'])",
    "    # Hysteresis on the threat, not on the clock -- run.py's own rule, and its",
    "    # own two constants. Re-deforming the running trajectory on every frame",
    "    # compounds: the repo measured that as replans going 2.5 -> 18.8 a run.",
    "    # Here it showed up as 21 rad of accumulated deviation and a path tied in",
    "    # knots. A threat that is new fires at once; one merely getting worse has",
    "    # to clear a floor as well; a clear path stands the whole thing down.",
    "    iters, dev, cleared = 0, 0.0, 0",
    "    if ttc is None:",
    "        s['engaged'], s['last_depth'] = False, 0.0",
    "    else:",
    "        gap = t_now - s['last_replan']",
    "        worse = depth > s['last_depth'] + s['worse_by'] and gap >= s['min_gap']",
    "        if (not s['engaged'] and gap >= s['min_gap']) or worse:",
    "            # Deform the *nominal* future, not the last deformation, keeping",
    "            # whatever has already been driven. run.py deforms its running",
    "            # trajectory and gets away with it because its obstacle passes",
    "            # through and the threat stands down; a cursor can be parked in",
    "            # the path forever, and each replan then pushes off the last one",
    "            # -- measured at 86 cm of tool displacement on an arm with about",
    "            # a metre of reach. From the nominal, the deviation is always",
    "            # just what clears the tube in front of it now.",
    "            base = np.vstack([s['active'][:lock], s['traj'][lock:]]) if lock else s['traj']",
    "            new, dv, it, ok = deform_minimal(base, s['times'], t_now, trk,",
    "                                            base_radius=s['base_radius'], n_sigma=s['n_sigma'],",
    "                                            clearance=s['clearance'], horizon=s['horizon'],",
    "                                            sigma_cap=s['sigma_cap'], lock_before=lock)",
    "            if ok: s['active'] = new",
    "            iters, dev, cleared = int(it), float(dv), int(bool(ok))",
    "            s['last_replan'], s['replans'] = t_now, s['replans'] + 1",
    "            s['deviation'] += float(dv)",
    "            s['engaged'], s['last_depth'] = (not ok), depth",
    "    # How far the tool has been pushed off the plan, in metres. The",
    "    # deformation's own figure is a sum of joint angles over every waypoint,",
    "    # which grows without bound across replans and means nothing to look at.",
    "    shift = max(float(np.linalg.norm(ur12e.fk_tcp_pos(a) - ur12e.fk_tcp_pos(b)))",
    "                for a, b in zip(s['active'], s['traj']))",
    "    q = s['active'][min(lock, len(s['active']) - 1)]",
    "    pts = arm_points(q)[0]",
    "    return [tube, -1.0 if ttc is None else float(ttc), -1 if idx is None else int(idx),",
    "            float(depth), int(s['replans']), float(shift), cleared,",
    "            [[float(a) for a in p] for p in pts],",
    "            [float(v) for v in trk.x[:3]],",
    "            [[float(v) for v in ur12e.fk_tcp_pos(a)] for a in s['active']],",
    "            _poses(q)]"
  ].join("\n");

  /* ---------- a painter's-algorithm renderer, in the 2D canvas ---------
     Enough of one to draw a robot: transform, project, cull, sort by depth,
     fill. There is no depth buffer, so triangles go down far-to-near, which is
     also what makes the translucent ones composite correctly on the way past.
     Everything in the scene -- the arm, the forecast cone, the trajectory --
     goes through the same sink, so the cone can pass in front of the forearm
     and behind the upper arm in the same frame without any special case.

     Measured in headless Chromium, which rasterises canvas in software and is
     the pessimistic case: 4000 filled triangles cost 1.7 ms, 8000 cost 3.6 ms.
     This scene draws about 6000. Pyodide is the expensive part of the frame.
     ------------------------------------------------------------------- */
  var BUCKETS = 512;

  function makeSink(cap) {
    var n = 0;
    var xs = new Float32Array(cap * 3), ys = new Float32Array(cap * 3);
    var dz = new Float32Array(cap), ci = new Int32Array(cap);
    var cnt = new Int32Array(BUCKETS), head = new Int32Array(BUCKETS);
    var order = new Int32Array(cap);
    var pal = [], seen = {};
    return {
      /* Colours are interned once and referred to by index. Building an
         "rgb(...)" string per triangle per frame is most of a millisecond. */
      colour: function (css) {
        var k = seen[css];
        if (k === undefined) { k = pal.length; pal.push(css); seen[css] = k; }
        return k;
      },
      count: function () { return n; },
      push: function (ax, ay, bx, by, cx, cy, depth, col) {
        if (n >= cap) return;
        var o = n * 3;
        // One winding for everything. Filling a batch as a single path is what
        // removes the hairline seams between neighbouring triangles, and the
        // nonzero rule only merges them if they turn the same way.
        if ((bx - ax) * (cy - ay) - (by - ay) * (cx - ax) < 0) {
          var tx = bx, ty = by; bx = cx; by = cy; cx = tx; cy = ty;
        }
        xs[o] = ax; ys[o] = ay; xs[o + 1] = bx; ys[o + 1] = by;
        xs[o + 2] = cx; ys[o + 2] = cy;
        dz[n] = depth; ci[n] = col; n++;
      },
      /* Counting sort into depth buckets. A comparator sort of six thousand
         triangles costs more than all the fills together; a bucket here is a
         five-hundredth of the scene's depth, far finer than the projection can
         show. Runs of one colour are then filled as a single path. */
      flush: function (g) {
        if (!n) return;
        var i, b, mn = Infinity, mx = -Infinity;
        for (i = 0; i < n; i++) { if (dz[i] < mn) mn = dz[i]; if (dz[i] > mx) mx = dz[i]; }
        var sc = mx > mn ? (BUCKETS - 1) / (mx - mn) : 0;
        cnt.fill(0);
        for (i = 0; i < n; i++) cnt[(dz[i] - mn) * sc | 0]++;
        var acc = 0;
        for (b = BUCKETS - 1; b >= 0; b--) { head[b] = acc; acc += cnt[b]; }
        for (i = 0; i < n; i++) order[head[(dz[i] - mn) * sc | 0]++] = i;
        var cur = -1;
        for (i = 0; i < n; i++) {
          var t = order[i], o = t * 3;
          if (ci[t] !== cur) {
            if (cur >= 0) { g.fillStyle = pal[cur]; g.fill(); }
            g.beginPath(); cur = ci[t];
          }
          g.moveTo(xs[o], ys[o]); g.lineTo(xs[o + 1], ys[o + 1]);
          g.lineTo(xs[o + 2], ys[o + 2]); g.closePath();
        }
        if (cur >= 0) { g.fillStyle = pal[cur]; g.fill(); }
        n = 0;
      },
      reset: function () { n = 0; }
    };
  }

  /* Perspective camera on a turntable: azimuth, elevation, distance. `fit`
     picks the distance by projecting the corners of a world box and closing in
     until they just fit, so the framing follows the scene rather than a
     hard-coded number. */
  function makeCam(w, h, az, el, target, fl) {
    var cam = { w: w, h: h, fl: fl, cx: w / 2, cy: h / 2 };
    cam.aim = function (az, el, target, dist) {
      var ce = Math.cos(el), f = [ce * Math.cos(az), ce * Math.sin(az), Math.sin(el)];
      cam.eye = [target[0] + f[0] * dist, target[1] + f[1] * dist, target[2] + f[2] * dist];
      var d = [-f[0], -f[1], -f[2]];
      var r = [-d[1], d[0], 0];                        // up x d, with up = +z
      var rl = Math.hypot(r[0], r[1]) || 1;
      r = [r[0] / rl, r[1] / rl, 0];
      cam.d = d;
      cam.r = r;
      cam.u = [d[1] * r[2] - d[2] * r[1], d[2] * r[0] - d[0] * r[2], d[0] * r[1] - d[1] * r[0]];
      return cam;
    };
    /* Closes in until the box just fits, then shifts the principal point so
       the box sits in the middle of the canvas, then does it again: an oblique
       view of a box is not centred on the projection of its centre, and
       fitting without the shift leaves a third of the frame empty floor. */
    cam.fit = function (pts, margin) {
      for (var round = 0; round < 3; round++) {
        var lo = 0.5, hi = 14.0;
        for (var it = 0; it < 30; it++) {
          var mid = (lo + hi) / 2;
          cam.aim(az, el, target, mid);
          if (ok(pts, margin)) hi = mid; else lo = mid;
        }
        cam.aim(az, el, target, hi);
        cam.dist0 = hi;
        var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (var i = 0; i < pts.length; i++) {
          var q = cam.project(pts[i]);
          if (!q) continue;
          if (q[0] < x0) x0 = q[0];
          if (q[0] > x1) x1 = q[0];
          if (q[1] < y0) y0 = q[1];
          if (q[1] > y1) y1 = q[1];
        }
        if (x0 > x1) break;
        cam.cx += w / 2 - (x0 + x1) / 2;
        cam.cy += h / 2 - (y0 + y1) / 2;
      }
      return cam;
    };
    function ok(pts, margin) {
      for (var i = 0; i < pts.length; i++) {
        var s = cam.project(pts[i]);
        if (!s) return false;
        if (s[0] < margin || s[0] > w - margin || s[1] < margin || s[1] > h - margin) return false;
      }
      return true;
    }
    cam.project = function (p) {
      var ex = p[0] - cam.eye[0], ey = p[1] - cam.eye[1], ez = p[2] - cam.eye[2];
      var z = ex * cam.d[0] + ey * cam.d[1] + ez * cam.d[2];
      if (z < 0.05) return null;
      var inv = cam.fl / z;
      return [cam.cx + (ex * cam.r[0] + ey * cam.r[1] + ez * cam.r[2]) * inv,
              cam.cy - (ex * cam.u[0] + ey * cam.u[1] + ez * cam.u[2]) * inv, z];
    };
    /* Screen point back onto a horizontal plane. This is how the cursor moves
       the obstacle: a ray out of the eye, met with z = `zp`. */
    cam.onPlane = function (sx, sy, zp) {
      var a = (sx - cam.cx) / cam.fl, b = -(sy - cam.cy) / cam.fl;
      var dx = cam.d[0] + a * cam.r[0] + b * cam.u[0];
      var dy = cam.d[1] + a * cam.r[1] + b * cam.u[1];
      var dz2 = cam.d[2] + a * cam.r[2] + b * cam.u[2];
      if (Math.abs(dz2) < 1e-6) return null;
      var t = (zp - cam.eye[2]) / dz2;
      if (t <= 0) return null;
      return [cam.eye[0] + dx * t, cam.eye[1] + dy * t, zp];
    };
    return cam.aim(az, el, target, 3.0);
  }

  /* The robot itself: the vendor's own meshes, positioned by the same joint
     frames the planner computes. `assets/ur12e.json` carries one triangle soup
     per link in that link's own frame, already through the URDF's mesh_offset,
     so drawing a pose is a matrix per link and nothing else. tools/bake_arm.py
     writes it, and says where every vertex came from. */
  var SHADES = 22;                 // quantised so the colour strings are reused
  var AMBIENT = 0.34;

  /* The key light rides on the camera: over the eye, up and to the left. A
     light fixed in the world is flattering from one side and a silhouette from
     the other, and the view here is chosen from the data rather than set by
     hand, so which side it lands on is not something to leave to luck. */
  function keyLight(cam) {
    var x = -cam.d[0] + 0.55 * cam.u[0] - 0.30 * cam.r[0];
    var y = -cam.d[1] + 0.55 * cam.u[1] - 0.30 * cam.r[1];
    var z = -cam.d[2] + 0.55 * cam.u[2] - 0.30 * cam.r[2];
    var n = Math.hypot(x, y, z) || 1;
    return [x / n, y / n, z / n];
  }

  function makeArm(doc, sink) {
    var links = [], most = 0;
    for (var i = 0; i < doc.links.length; i++) {
      var parts = [];
      for (var j = 0; j < doc.links[i].parts.length; j++) {
        var p = doc.links[i].parts[j];
        var v = new Float32Array(p.v.length);
        for (var k = 0; k < p.v.length; k++) v[k] = p.v[k] * doc.unit;
        most = Math.max(most, v.length / 3);
        var ramp = new Int32Array(SHADES);
        for (var s = 0; s < SHADES; s++) {
          var t = s / (SHADES - 1);
          // A flat multiply leaves the near-black trim shapeless, so the light
          // adds as well as scales. Both terms are the material's, not a tint.
          ramp[s] = sink.colour("rgb(" +
            Math.min(255, Math.round(p.c[0] * t + 44 * t)) + "," +
            Math.min(255, Math.round(p.c[1] * t + 44 * t)) + "," +
            Math.min(255, Math.round(p.c[2] * t + 44 * t)) + ")");
        }
        parts.push({ v: v, f: new Int32Array(p.f), ramp: ramp });
      }
      links.push(parts);
    }
    var wx = new Float32Array(most), wy = new Float32Array(most), wz = new Float32Array(most);
    var sx = new Float32Array(most), sy = new Float32Array(most), sz = new Float32Array(most);

    return {
      links: links.length,
      /* `poses` is one row-major 3x4 per link, straight out of the FK. */
      draw: function (cam, poses) {
        var ex = cam.eye[0], ey = cam.eye[1], ez = cam.eye[2];
        var d0 = cam.d[0], d1 = cam.d[1], d2 = cam.d[2];
        var r0 = cam.r[0], r1 = cam.r[1], r2 = cam.r[2];
        var u0 = cam.u[0], u1 = cam.u[1], u2 = cam.u[2];
        var L = keyLight(cam), L0 = L[0], L1 = L[1], L2 = L[2];
        for (var li = 0; li < links.length && li < poses.length; li++) {
          var T = poses[li];
          for (var pi = 0; pi < links[li].length; pi++) {
            var part = links[li][pi], v = part.v, f = part.f, ramp = part.ramp;
            var nv = v.length / 3, i, o;
            for (i = 0; i < nv; i++) {
              o = i * 3;
              var a = v[o], b = v[o + 1], c = v[o + 2];
              var X = T[0] * a + T[1] * b + T[2] * c + T[3];
              var Y = T[4] * a + T[5] * b + T[6] * c + T[7];
              var Z = T[8] * a + T[9] * b + T[10] * c + T[11];
              wx[i] = X; wy[i] = Y; wz[i] = Z;
              var qx = X - ex, qy = Y - ey, qz = Z - ez;
              var z = qx * d0 + qy * d1 + qz * d2;
              sz[i] = z;
              var inv = cam.fl / (z > 0.05 ? z : 0.05);
              sx[i] = cam.cx + (qx * r0 + qy * r1 + qz * r2) * inv;
              sy[i] = cam.cy - (qx * u0 + qy * u1 + qz * u2) * inv;
            }
            for (i = 0; i < f.length; i += 3) {
              var A = f[i], B = f[i + 1], C = f[i + 2];
              var za = sz[A], zb = sz[B], zc = sz[C];
              if (za < 0.05 || zb < 0.05 || zc < 0.05) continue;
              var e1x = wx[B] - wx[A], e1y = wy[B] - wy[A], e1z = wz[B] - wz[A];
              var e2x = wx[C] - wx[A], e2y = wy[C] - wy[A], e2z = wz[C] - wz[A];
              var nx = e1y * e2z - e1z * e2y;
              var ny = e1z * e2x - e1x * e2z;
              var nz = e1x * e2y - e1y * e2x;
              // Facing test in world space: the outward normal must lean back
              // towards the eye. Doing it here rather than from the screen
              // winding keeps it independent of which way y runs on a canvas.
              if (nx * (wx[A] - ex) + ny * (wy[A] - ey) + nz * (wz[A] - ez) >= 0) continue;
              var nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
              var lam = (nx * L0 + ny * L1 + nz * L2) / nl;
              var sh = AMBIENT + (1 - AMBIENT) * (lam > 0 ? lam : 0);
              var lvl = (sh * (SHADES - 1) + 0.5) | 0;
              sink.push(sx[A], sy[A], sx[B], sy[B], sx[C], sy[C],
                        (za + zb + zc) / 3, ramp[lvl > SHADES - 1 ? SHADES - 1 : lvl]);
            }
          }
        }
      }
    };
  }

  /* ---------- the annotations, in the same depth sort as the robot ----- */
  function makeMarks(sink) {
    var ring = [];                                   // unit circle, precomputed
    for (var i = 0; i <= 24; i++) {
      ring.push([Math.cos(i / 24 * 6.283185), Math.sin(i / 24 * 6.283185)]);
    }
    /* A camera-facing disc. `col` may be -1 for an outline only: two dozen
       translucent fills piled on each other stop reading as a sphere and start
       reading as a smudge, which is what the arm's collision model did. */
    function disc(cam, p, radius, col, edge) {
      var s = cam.project(p);
      if (!s) return;
      var rr = cam.fl * radius / s[2];
      if (rr < 0.6) return;
      // Segments by how big it lands. A dozen around a sphere the size of a
      // fingernail is detail nobody sees, and there are thirty of them.
      var st = rr > 20 ? 1 : rr > 8 ? 2 : 4;
      var i;
      if (col >= 0) {
        for (i = 0; i < 24; i += st) {
          sink.push(s[0], s[1],
                    s[0] + rr * ring[i][0], s[1] + rr * ring[i][1],
                    s[0] + rr * ring[i + st][0], s[1] + rr * ring[i + st][1], s[2], col);
        }
      }
      if (edge === undefined) return;
      var w = 1.1;
      for (i = 0; i < 24; i += st) {
        var ax = s[0] + rr * ring[i][0], ay = s[1] + rr * ring[i][1];
        var bx = s[0] + rr * ring[i + st][0], by = s[1] + rr * ring[i + st][1];
        var ix = s[0] + (rr - w) * ring[i][0], iy = s[1] + (rr - w) * ring[i][1];
        var jx = s[0] + (rr - w) * ring[i + st][0], jy = s[1] + (rr - w) * ring[i + st][1];
        sink.push(ax, ay, bx, by, ix, iy, s[2] - 1e-4, edge);
        sink.push(bx, by, jx, jy, ix, iy, s[2] - 1e-4, edge);
      }
    }
    /* A world segment as a screen-space ribbon of constant pixel width. Depth
       is the near end, so a path crossing the arm is cut where it should be. */
    function bar(cam, a, b, px, col) {
      var p = cam.project(a), q = cam.project(b);
      if (!p || !q) return;
      var dx = q[0] - p[0], dy = q[1] - p[1], L = Math.hypot(dx, dy);
      if (L < 0.01) return;
      var nx = -dy / L * px, ny = dx / L * px, z = Math.min(p[2], q[2]);
      sink.push(p[0] + nx, p[1] + ny, q[0] + nx, q[1] + ny, q[0] - nx, q[1] - ny, z, col);
      sink.push(p[0] + nx, p[1] + ny, q[0] - nx, q[1] - ny, p[0] - nx, p[1] - ny, z, col);
    }
    function path(cam, pts, px, col, step) {
      for (var i = 0; i + 1 < pts.length; i += (step || 1)) bar(cam, pts[i], pts[i + 1], px, col);
    }
    /* A flat disc lying in the z = 0 plane. Not a billboard: it is the shadow,
       and it has to foreshorten with the floor or it reads as a balloon. */
    function patch(cam, x, y, radius, col) {
      var c = cam.project([x, y, 0.001]);
      if (!c) return;
      var prev = null;
      for (var i = 0; i <= 24; i++) {
        var s = cam.project([x + radius * ring[i][0], y + radius * ring[i][1], 0.001]);
        if (prev && s) sink.push(c[0], c[1], prev[0], prev[1], s[0], s[1], c[2] + 0.02, col);
        prev = s;
      }
    }
    return { disc: disc, bar: bar, path: path, patch: patch };
  }

  /* ---------- see it coming: track, forecast, deform ------------------
     The arm is the real one: `assets/ur12e.json` is Universal Robots' own
     visual meshes for the UR12e, decimated, drawn at the joint frames the
     planner's own FK returns. It used to be a polyline through those frames,
     which is the skeleton the planner reasons about and not the robot.

     The cone is the whole point -- it is drawn from the tracker's own forecast
     covariance, not from a shape chosen to look like one -- so the reader can
     watch it open with the horizon and then saturate where sigma_cap puts it.
     ------------------------------------------------------------------- */
  var foresee = (function () {
    var cvf = fitCanvas(document.getElementById("foresee-canvas"), 0.62, 0.92);
    if (!cvf) return { start: function () {} };
    var g = cvf.getContext("2d");
    var readEl = document.getElementById("foresee-read");
    var runEl = document.getElementById("foresee-run");
    var nominal = [], radii = [], poseTrack = [], duration = 6.0, planeZ = 0.32;
    var legs = 0;                    // how many legs of the cycle have run

    /* A leg is [tcp path, seconds, pose per waypoint]. The camera is not
       re-framed: the cycle runs between the same two poses forever. */
    function leg(next) {
      nominal = next[0]; duration = next[1]; poseTrack = next[2];
      legs++;
    }
    var live = false, t = 0, raf = 0, last = 0, busy = false;
    var state = null, cursor = null;
    var sink = makeSink(24000), marks = makeMarks(sink), arm = null, cam = null;
    var GRID = 0;                    // half-width of the floor, in 0.25 m cells

    var INK = sink.colour("rgba(65,65,76,0.85)");
    var PLAN = sink.colour("rgba(150,150,164,0.85)");
    var WARN = sink.colour("rgba(154,74,38,0.90)");
    var SAFE = sink.colour("rgba(63,107,87,0.90)");
    var OBST = sink.colour("rgba(154,74,38,0.55)");
    var EDGE = sink.colour("rgba(122,58,30,0.85)");
    var SHADOW = sink.colour("rgba(65,65,76,0.10)");
    var HULL = sink.colour("rgba(65,65,76,0.16)");
    var CONE = [], CONE_EDGE = sink.colour("rgba(154,74,38,0.22)");
    for (var ci = 0; ci < 12; ci++) {
      CONE.push(sink.colour("rgba(154,74,38," + (0.030 + 0.055 * (1 - ci / 12)).toFixed(3) + ")"));
    }

    /* The camera frames the box the arm actually sweeps, which foresee_init
       measures over the whole nominal trajectory rather than guessing. */
    function place(bounds) {
      // foresee_init already padded these by the fattest link radius, so the
      // margin here is only to keep the silhouette off the canvas edge.
      var lo = bounds[0], hi = bounds[1], pad = 0.03;
      var box = [];
      for (var i = 0; i < 8; i++) {
        box.push([(i & 1 ? hi[0] + pad : lo[0] - pad),
                  (i & 2 ? hi[1] + pad : lo[1] - pad),
                  (i & 4 ? hi[2] + pad : Math.min(lo[2], 0.0))]);
      }
      var mid = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (Math.min(lo[2], 0) + hi[2]) / 2];
      GRID = Math.ceil(Math.max(Math.abs(lo[0]), Math.abs(hi[0]),
                                Math.abs(lo[1]), Math.abs(hi[1])) / 0.25);
      // Looking across the reach rather than down it: at the azimuth the arm
      // itself points, a six-jointed robot projects to a blob.
      cam = makeCam(cvf._w, cvf._h, 1.70, 0.34, mid, cvf._h * 1.45);
      return cam.fit(box, 6);
    }

    function floor() {
      // The mounting plane, ruled every 0.25 m. It is the only thing in the
      // scene with a size the reader already knows, so it is what makes the
      // cone's width readable as a distance rather than as a shape.
      var e = GRID * 0.25;
      g.save();
      g.lineWidth = 1;
      for (var k = -GRID; k <= GRID; k++) {
        var v = k * 0.25;
        g.strokeStyle = k === 0 ? C.mut : C.rule;
        line([v, -e, 0], [v, e, 0]);
        line([-e, v, 0], [e, v, 0]);
      }
      g.restore();
    }
    function line(a, b) {
      var p = cam.project(a), q = cam.project(b);
      if (!p || !q) return;
      g.beginPath(); g.moveTo(p[0], p[1]); g.lineTo(q[0], q[1]); g.stroke();
    }

    function draw() {
      g.clearRect(0, 0, cvf._w, cvf._h);
      g.fillStyle = C.paper; g.fillRect(0, 0, cvf._w, cvf._h);
      if (!cam) return;
      floor();
      sink.reset();

      marks.path(cam, nominal, 1.1, PLAN, 2);

      // Before the cursor arrives there is no tracker and no threat, but there
      // is still a plan: the arm drives it, so the section is a robot rather
      // than an empty floor while the reader is reading the paragraph above.
      var poses = null;
      if (poseTrack.length) {
        var w = Math.round(t / duration * (poseTrack.length - 1));
        poses = poseTrack[w < 0 ? 0 : w >= poseTrack.length ? poseTrack.length - 1 : w];
      }
      if (state) {
        var tube = state[0], ttc = state[1], iters = state[4], dev = state[5];
        var pts = state[7], est = state[8], active = state[9];
        poses = state[10];

        // the cone, from the tracker's forecast: a sphere per horizon, radius
        // r_obstacle + n_sigma * sigma(h), saturating where sigma_cap puts it
        for (var i = 0; i < tube.length; i++) {
          marks.disc(cam, tube[i], tube[i][3], CONE[Math.min(CONE.length - 1, i)], CONE_EDGE);
        }
        marks.path(cam, active, 2.0, ttc > 0 ? WARN : SAFE);
      }
      if (arm && poses) arm.draw(cam, poses);
      if (state) {
        // what the planner checks: a sphere per skeleton point, sized to cover
        // the real link. An outline, because the robot underneath is the point.
        for (var k = 0; k < pts.length; k++) marks.disc(cam, pts[k], radii[k] || 0.05, -1, HULL);

        if (cursor) {
          marks.patch(cam, cursor[0], cursor[1], 0.05, SHADOW);
          marks.bar(cam, [cursor[0], cursor[1], 0], cursor, 0.8, SHADOW);
          marks.disc(cam, cursor, 0.05, OBST, EDGE);
        }
        marks.disc(cam, est, 0.028, INK);        // where the filter thinks it is

        var tubeTxt = "tube " + tube[0][3].toFixed(2) + " m → " +
                      tube[tube.length - 1][3].toFixed(2) + " m";
        readEl.textContent = ttc > 0
          ? "collision in " + ttc.toFixed(2) + " s  ·  " + iters + " replan" +
            (iters === 1 ? "" : "s") + ", tool " + (dev * 100).toFixed(0) +
            " cm off the plan  ·  " + tubeTxt
          : "clear over the 2.5 s horizon  ·  " + iters + " replan" +
            (iters === 1 ? "" : "s") + " so far  ·  " + tubeTxt;
      }
      sink.flush(g);
    }

    function tick(now) {
      raf = requestAnimationFrame(tick);
      if (!live || asleep("foresee")) return;
      var dt = last ? Math.min(0.05, (now - last) / 1000) : 0.02;
      last = now;
      t += dt;
      if (t > duration) {
        // The motion does not stop and does not start again: the next leg is
        // planned from where this one ended and sent back the other way, so
        // the replanning is continuous and its count keeps climbing.
        t = 0;
        try { leg(pyodide.runPython("foresee_advance()").toJs()); }
        catch (e) { /* keep driving the leg we have rather than freezing */ }
      }
      if (busy || !cursor) { draw(); return; }
      busy = true;
      try {
        pyodide.globals.set("__ox", cursor[0]);
        pyodide.globals.set("__oy", cursor[1]);
        pyodide.globals.set("__oz", cursor[2]);
        pyodide.globals.set("__dt", dt);
        pyodide.globals.set("__t", t);
        state = pyodide.runPython("foresee_step(__ox, __oy, __oz, __dt, __t)").toJs();
      } catch (e) { /* one bad frame must not kill the loop */ }
      busy = false;
      draw();
    }

    function at(ev) {
      var b = cvf.getBoundingClientRect();
      var pt = ev.touches ? ev.touches[0] : ev;
      if (!cam) return null;
      return cam.onPlane((pt.clientX - b.left) / b.width * cvf._w,
                         (pt.clientY - b.top) / b.height * cvf._h, planeZ);
    }

    return {
      /* `mesh` is assets/ur12e.json; without it the section still runs, it just
         has nothing to draw the robot with, so it is not allowed to throw. */
      start: function (meta, mesh) {
        nominal = meta[0]; radii = meta[1]; duration = meta[2]; poseTrack = meta[4];
        legs = 0;
        planeZ = nominal.reduce(function (a, p) { return a + p[2]; }, 0) / nominal.length;
        place(meta[3]);
        if (mesh) arm = makeArm(mesh, sink);
        cursor = null; live = true; t = 0; last = 0;
        // Loaded, but nothing to report until there is an obstacle to track --
        // leaving the loading line up reads as a demo that never finished.
        readEl.textContent = "move the cursor into the cell · " +
          nominal.length + " waypoints over " + duration.toFixed(1) + " s";
        cvf.addEventListener("pointermove", function (e) { cursor = at(e); });
        cvf.addEventListener("pointerleave", function () { cursor = null; });
        cvf.addEventListener("touchmove", function (e) { cursor = at(e); e.preventDefault(); },
                             { passive: false });
        if (runEl) runEl.addEventListener("click", function () {
          t = 0; state = null;
          try { leg(pyodide.runPython("foresee_reset()").toJs()); } catch (e) { /* ignore */ }
          draw();
        });
        if (!raf) raf = requestAnimationFrame(tick);
        draw();
      }
    };
  })();

  async function bootForesee(pending, mesh) {
    if (!document.getElementById("foresee-canvas")) return;
    try {
      log("loading the predictive replanner from " + FORESEE.repo + "…");
      var texts = await Promise.all(pending || FORESEE.files.map(fetchForeseeFile));
      for (var i = 0; i < FORESEE.files.length; i++) {
        pyodide.globals.set("__src", texts[i]);
        pyodide.globals.set("__path", "/pr/" + FORESEE.files[i]);
        pyodide.runPython("arm_write(__path, __src)");
        log("  " + FORESEE.files[i] + "  " + texts[i].length.toLocaleString() + " bytes");
      }
      pyodide.globals.set("__path", "/pr/predictive_replanning/__init__.py");
      pyodide.globals.set("__src", "");
      pyodide.runPython("arm_write(__path, __src)");
      pyodide.runPython(FORESEE_PY);
      var meta = pyodide.runPython("foresee_init()").toJs();
      foresee.start(meta, mesh);
      live("foresee-canvas");
      log("predictive replanner online: " + meta[0].length + "-waypoint plan over " +
          meta[2].toFixed(1) + " s, " + meta[1].length + " collision spheres on the arm", "ok");
      if (mesh) {
        log("  UR12e and Hand-E meshes: " + mesh.triangles.toLocaleString() +
            " triangles from " + mesh.sources.ur_description.commit.slice(0, 7) + " and " +
            mesh.sources.hande_description.commit.slice(0, 7), "ok");
      }
    } catch (e) {
      log("predictive replanner unavailable: " + String(e && e.message || e)
          .split("\n").slice(-3).join(" | "), "err");
    }
  }

  async function fetchForeseeMesh() {
    var r = await fetch(FORESEE.mesh, { cache: "no-cache" });
    if (!r.ok) throw new Error(FORESEE.mesh + ": HTTP " + r.status);
    return r.json();
  }

  async function fetchForeseeFile(rel) {
    var url = "https://raw.githubusercontent.com/" + FORESEE.repo + "/" +
              FORESEE.branch + "/" + rel;
    var r = await fetch(url, { cache: "no-cache" });
    if (!r.ok) throw new Error(rel + ": HTTP " + r.status);
    return r.text();
  }

  async function fetchArmFile(rel) {
    var url = "https://raw.githubusercontent.com/" + ARM.repo + "/" + ARM.branch + "/" + rel;
    var r = await fetch(url, { cache: "no-cache" });
    if (!r.ok) throw new Error(rel + ": HTTP " + r.status);
    return r.text();
  }

  async function boot() {
    try {
      /* Everything that can be in flight at once, is.
         The Python is plain text on a CDN and the runtime is a wasm bundle on
         another; neither download knows the other exists, and no source needs
         an interpreter to arrive. Awaited in sequence -- runtime, then numpy,
         then thirteen files one at a time -- the page paid for every round trip
         end to end. Started together it pays for the slowest one.
         The awaits below are then all on promises that are already resolving,
         so the order they are read in is still the order they are logged in.
         That is deliberate: the log is the load-bearing part of this page and a
         race-ordered one would be unreadable. */
      log("loading pyodide runtime…");
      var srcP = {};
      for (var mk in MODULES) srcP[MODULES[mk].file] = fetchSource(MODULES[mk].file);
      var armP = ARM.files.map(function (rel) { return fetchArmFile(rel); });
      var seeP = FORESEE.files.map(function (rel) { return fetchForeseeFile(rel); });
      var meshP = fetchForeseeMesh();
      meshP.catch(function () {});
      // A rejected promise nobody has awaited yet is an unhandled rejection.
      // These are all awaited below, but not before the browser notices.
      Object.keys(srcP).forEach(function (k) { srcP[k].catch(function () {}); });
      armP.forEach(function (q) { q.catch(function () {}); });
      seeP.forEach(function (q) { q.catch(function () {}); });

      // After the fetches, not before: if the runtime script failed to arrive
      // this call throws synchronously, and there is no reason to lose the
      // downloads to that.
      var pyReady = loadPyodide({ indexURL: "https://cdn.jsdelivr.net/pyodide/v0.26.2/full/" })
        .then(function (p) { return p.loadPackage("numpy").then(function () { return p; }); });
      window.__pyodide = pyodide = await pyReady;
      log("pyodide " + pyodide.version, "ok");
      log("numpy ready", "ok");
      pyodide.runPython(BOOTSTRAP);
      log("ros stubbed at the import boundary", "ok");

      for (var key in MODULES) {
        var m = MODULES[key];
        var src = await srcP[m.file];
        pyodide.globals.set("__src", src.text);
        pyodide.globals.set("__name_", m.file.replace(".py", ""));
        var found = pyodide.runPython("load_module(__name_, __src)").toJs();
        log(m.file + "  " + src.text.length.toLocaleString() + " bytes from " +
            src.branch + "  ->  " + found.join(", "), "ok");
      }
      ready = true;
      runBtn.disabled = false;
      runLabel.textContent = "Run planner";
      live("map");
      log("ready. draw a map and hit run.", "ok");

      // The arm goes last on purpose: its harness stubs ROS for itself, and
      // the nav modules have already bound their own names by now. The
      // replanning package comes first because the arm's own kinematics are
      // its: `arm_ik` imports `predictive_replanning.ur12e`, so those files
      // have to be on disk before `arm_init` places a single joint.
      // The meshes are a nicety; the replanners are the demos. If they failed
      // to arrive both sections still run, without a robot to look at.
      var mesh = null;
      try { mesh = await meshP; } catch (e) {
        log(FORESEE.mesh + " unavailable: " + String(e && e.message || e), "err");
      }
      await bootForesee(seeP, mesh);
      await bootArm(armP, mesh);
    } catch (e) {
      log(String(e && e.message ? e.message : e), "err");
      runLabel.textContent = "Failed to load";
      /* And say so on each plate, not only on this one's button.
       *
       * The sections below this are drawn by Python that arrives over
       * the network -- the runtime from a CDN, the modules from the
       * repository -- and when either does not arrive their canvases are
       * never made live, so they sit at opacity 0 and the section reads as
       * a gap. Measured with the runtime blocked: six of the seven plates
       * had no ink at all, no console error was raised, and the replan
       * plate went on saying "loading the predictive replanner" for as long
       * as anybody waited. lab/lab.js already does this for the two plates
       * it owns; this is the same sentence for the rest of them. */
      var why = String(e && e.message ? e.message : e).slice(0, 120);
      ["arm-read", "foresee-read"].forEach(function (id) {
        var el = document.getElementById(id);
        if (el) el.textContent = "the runtime failed to load: " + why;
      });
    }
  }

  async function run() {
    if (!ready || running) return;
    running = true;
    runBtn.disabled = true; runLabel.textContent = "Planning…";
    if (raf) cancelAnimationFrame(raf);
    result = null; replay = 0; draw();
    document.getElementById("s-ms").textContent = "…";
    document.getElementById("s-len").textContent = "…";
    document.getElementById("s-exp").textContent = "…";
    await new Promise(function (r) { setTimeout(r, 16); });

    try {
      var m = MODULES[planner];
      pyodide.globals.set("__flat", Array.from(grid));
      var out = pyodide.runPython(
        "run('" + planner + "', '" + m.file.replace(".py", "") + "', '" + m.cls + "', " +
        "__flat.to_py() if hasattr(__flat,'to_py') else list(__flat), " +
        ROWS + ", " + COLS + ", " + start.r + ", " + start.c + ", " + goal.r + ", " + goal.c + ")"
      ).toJs();
      result = { path: out[0], explored: out[1], ms: out[2] };
      log(planner + ": " + (result.path.length ? result.path.length + " cells" : "no path") +
          ", " + result.explored.length.toLocaleString() + " expanded, " +
          result.ms.toFixed(1) + " ms", result.path.length ? "ok" : "err");
      raf = requestAnimationFrame(animate);
    } catch (e) {
      log(String(e && e.message ? e.message : e).split("\n").slice(-4).join(" | "), "err");
    }
    running = false;
    runBtn.disabled = false; runLabel.textContent = "Run planner";
  }


  // A canvas fades in once whatever draws it is actually ready. Opacity
  // only: a canvas that moves is a full repaint of everything on it.
  function live(id) {
    var el = document.getElementById(id);
    if (el) el.classList.add("is-live");
  }

  /* ---------- reach in: the arm's obstacle detector ---------------------
     Same idea as above, different repo. tests/harness.py drives the real
     _cloud_cb on synthetic RealSense frames; every count on the right is read
     off the node's own filter calls, not recomputed. The blind spot near a
     link is the self-filter doing its job, and you can find it with the
     cursor.
     ------------------------------------------------------------------- */
  var arm = (function () {
    var cvn = fitCanvas(document.getElementById("arm"), 620 / 1204, 1.18);
    if (!cvn) return { start: function () {} };
    var g = cvn.getContext("2d");
    var readEl = document.getElementById("arm-read");
    /* The camera plate and the pipeline panel sit side by side when there is
       room and stack when there is not. VIEW was a hard 604, which is wider
       than the whole canvas on a phone -- the panel's width came out negative
       and every label in it was drawn off the left edge. */
    var VIEW = cvn._narrow ? cvn._w : Math.round(cvn._w * 0.502),
        VIEW_H = cvn._narrow ? Math.round(cvn._h * 0.60) : cvn._h;
    var PAD = 30;
    /* The camera plate is drawn under a scale, because the node's image
       coordinates are a fixed 604x620 and the plate is whatever the column
       gives it. Anything converting between a pointer and an image coordinate
       has to go through this, in both directions. */
    var KCAM = Math.min(VIEW / 604, VIEW_H / 620);
    var live = false, lastF = 0, cur = { u: 300, v: 300 }, have = false;
    var links = [], chain = [], meta = null, f = null, radius = 0.07;
    var hist = [];                                    // recent decisions, for the strip
    var t0 = 0, PERIOD = 14000;                       // one pick-and-place loop
    /* The robot, from the same asset the section below draws. `cam3` is this
       scene's pinhole wrapped so the mesh renderer can use it: scene.py's
       optical frame is x right, y down, z forward, and the renderer wants an
       up axis, so `u` is the negated down row. */
    var sink = makeSink(20000), armMesh = null, cam3 = null;
    /* Half a cube the jaws can close on, four fifths of the Hand-E's 0.025 m
       stroke. Drawn in metres because the arm around it now is. */
    var PAYLOAD_HALF = 0.8 * 0.025;

    function pinhole(rows, eye, k) {
      var down = rows[1];
      return { eye: eye, r: rows[0], d: rows[2],
               u: [-down[0], -down[1], -down[2]],
               fl: k[0], cx: k[1], cy: k[2] };
    }

    function bar(x, y, w, h, frac, colour, alpha) {
      g.fillStyle = C.rule; g.globalAlpha = 0.55;
      g.fillRect(x, y, w, h);
      g.globalAlpha = alpha === undefined ? 1 : alpha;
      g.fillStyle = colour;
      g.fillRect(x, y, Math.max(1, w * Math.min(1, Math.max(0, frac))), h);
      g.globalAlpha = 1;
    }
    function label(t, x, y, colour, size, align) {
      g.fillStyle = colour || C.ink3 || C.mut;
      g.font = (size || 10) + "px ui-monospace, SFMono-Regular, Menlo, monospace";
      g.textAlign = align || "left"; g.textBaseline = "alphabetic";
      g.fillText(t, x, y);
    }

    function paint() {
      g.fillStyle = C.paper; g.fillRect(0, 0, cvn._w, cvn._h);

      // ── the camera plate ──────────────────────────────────────────
      g.save(); g.beginPath(); g.rect(0, 0, VIEW, VIEW_H); g.clip();
      g.fillStyle = "#14140f"; g.fillRect(0, 0, VIEW, VIEW_H);

      /* Everything below is in the node's own image coordinates -- the point
         cloud comes back already projected through F, CX, CY -- and those were
         drawn onto the plate one to one. That only works while the plate is
         the size it was designed at: shrink it and the view crops instead of
         fitting, which on a phone meant most of the arm was outside the plate.
         Scaling the camera-space block fits the whole frame; the plate's own
         labels are drawn after the restore, so they keep their real size. */
      g.save(); g.scale(KCAM, KCAM);

      if (f) {
        var pu = f[0], pv = f[1], pc = f[2];
        for (var i = 0; i < pu.length; i++) {
          var c = pc[i];
          g.fillStyle = "rgb(" + ((c >> 16) & 255) + "," + ((c >> 8) & 255) + "," + (c & 255) + ")";
          g.fillRect(pu[i], pv[i], 1.9, 1.9);
        }
      }

      /* The robot: Universal Robots' and Robotiq's own meshes, at the joint
         frames the IK returns, through this scene's own pinhole. It used to be
         tapered shells between projected joint origins -- a drawing of an arm,
         with the joints themselves coming from a two-link solve that had the
         elbow half a metre from where a UR12e puts it. `armMesh` is the same
         asset the section below uses; if it did not arrive, the chain still
         draws as capsules so the detector still has something to filter. */
      if (links.length && armMesh && cam3 && f && f[32]) {
        sink.reset();
        armMesh.draw(cam3, f[32]);
        sink.flush(g);
      } else if (links.length) {
        g.strokeStyle = "#3f5f66"; g.lineCap = "round"; g.lineJoin = "round";
        chain.forEach(function (sg) {
          var a = links[sg[0]], b = links[sg[1]];
          g.lineWidth = 18; g.beginPath();
          g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke();
        });
        g.lineCap = "butt";
      }
      if (links.length) {
        // 28 payload uv+z, 29 gripper opening, 30 held, 31 per-joint depth,
        // 32 the ten link poses -- the frame array is positional and these
        // live past SPHERE_RADIUS.
        var pay = f && f[28] ? f[28] : null, held = !!(f && f[30]);

        // the thing it is moving, drawn last so the gripper does not bury it
        var drawPayload = function () {
        if (pay && pay.length) {
          // Sized in metres now that the arm around it is: a cube the jaws can
          // close on, taken as four fifths of the Hand-E's stroke rather than
          // as a number typed here, projected through the same pinhole. It
          // used to be scaled off the drawn taper, because a physical size
          // against a two-link stand-in came out four times the wrist.
          var pr = Math.max(2.5, cam3 ? cam3.fl * PAYLOAD_HALF / Math.max(0.05, pay[2]) : 8);
          g.beginPath();
          g.rect(pay[0] - pr, pay[1] - pr, pr * 2, pr * 2);
          g.fillStyle = held ? "#e0a03a" : "#c98a2e";
          g.globalAlpha = 0.95; g.fill(); g.globalAlpha = 1;
          g.strokeStyle = "#f0c979"; g.lineWidth = 1.2; g.stroke();
          if (!held) {
            g.globalAlpha = 0.35; g.strokeStyle = "#f0c979";
            g.beginPath(); g.ellipse(pay[0], pay[1] + pr * 1.1, pr * 1.3, pr * 0.42, 0, 0, 6.284);
            g.stroke(); g.globalAlpha = 1;
          }
        }
        };

        // the tool, and the radius inside which the node cancels and replans
        var tp = links[links.length - 1];
        g.globalAlpha = f && f[20] ? 0.9 : 0.34;
        g.strokeStyle = f && f[20] ? "#ff8a5c" : "#5aa5af";
        g.setLineDash([3, 4]); g.lineWidth = 1;
        g.beginPath(); g.arc(tp[0], tp[1], 46, 0, 6.284); g.stroke();
        g.setLineDash([]); g.globalAlpha = 1;
        g.fillStyle = f && f[20] ? "#ff8a5c" : "#5aa5af";
        g.beginPath(); g.arc(tp[0], tp[1], 4.2, 0, 6.284); g.fill();
        drawPayload();
        label("tool0", tp[0] + 9, tp[1] + 4, f && f[20] ? "#ff8a5c" : "#5aa5af", 9);
      }

      // the motion currently executing, as the watch loop sees it
      if (f && f[25] && f[25].length > 1) {
        var pre = /PREEMPT|cancelled/.test(f[22]);
        g.strokeStyle = pre ? "#ff8a5c" : "#8b8578";
        g.globalAlpha = pre ? 0.85 : 0.5; g.lineWidth = 1.4;
        g.setLineDash([5, 4]);
        g.beginPath();
        f[25].forEach(function (p, i) { i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]); });
        g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
      }
      // the collision object the node injected, at its own SPHERE_RADIUS
      if (f && f[26] && f[26].length) {
        var sp = f[26];
        g.strokeStyle = "#ff8a5c"; g.globalAlpha = 0.55; g.lineWidth = 1.4;
        g.beginPath(); g.arc(sp[0], sp[1], Math.max(8, sp[2]), 0, 6.284); g.stroke();
        g.globalAlpha = 0.10; g.fillStyle = "#ff8a5c"; g.fill();
        g.globalAlpha = 1;
        label("sphere r=" + f[27].toFixed(2), sp[0] + Math.max(8, sp[2]) + 6,
              sp[1] + 3, "#ff8a5c", 9);
      }

      if (f && have) {
        var ox = f[3], oy = f[4], orad = Math.max(6, f[5]), hit = f[6];
        if (!have) { ox = -999; }
        // the obstacle you are holding
        g.strokeStyle = hit ? "#ff8a5c" : "#d7d3c6";
        g.lineWidth = 1.8;
        g.setLineDash(hit ? [] : [4, 4]);
        g.beginPath(); g.arc(ox, oy, orad, 0, 6.284); g.stroke();
        g.setLineDash([]);
        if (hit) {                                    // where the node put it
          var d = f[7];
          g.strokeStyle = "#ff8a5c"; g.lineWidth = 1.2;
          g.beginPath();
          g.moveTo(d[0] - 11, d[1]); g.lineTo(d[0] - 4, d[1]);
          g.moveTo(d[0] + 4, d[1]); g.lineTo(d[0] + 11, d[1]);
          g.moveTo(d[0], d[1] - 11); g.lineTo(d[0], d[1] - 4);
          g.moveTo(d[0], d[1] + 4); g.lineTo(d[0], d[1] + 11);
          g.stroke();
        }
      }
      g.restore();                       // out of camera space

      // plate label
      label("CAMERA  /  depth + color points", 16, 24, "#8b8578", 10);
      // The provenance line does not fit a phone-width plate, and a sentence
      // cut off mid-word reads worse than a shorter one that ends.
      label(meta ? ("pick_z_offset " + meta[9] + "  ·  place_y_offset " + meta[10] +
            (cvn._narrow ? "" : "  ·  read from the node")) : "", 16, 40, "#8b8578", 9.5);
      label("arm chain", 16, 58, "#5aa5af", 9.5);
      if (have) label("your hand", 82, 58, f && f[6] ? "#ff8a5c" : "#8b8578", 9.5);

      g.restore();
      g.strokeStyle = C.rule; g.lineWidth = 1;
      g.strokeRect(0.5, 0.5, VIEW - 1, VIEW_H - 1);

      // ── the pipeline, stage by stage ──────────────────────────────
      var X = cvn._narrow ? PAD : VIEW + PAD,
          W = (cvn._narrow ? cvn._w : cvn._w - VIEW) - PAD * 2,
          y = cvn._narrow ? VIEW_H + 34 : 40;
      label("PIPELINE", X, y - 14, C.signal, 10);
      if (!f) {
        label("move the cursor over the camera plate", X, y + 10, C.mut, 12);
        return;
      }
      var total = f[11], rows = [
        ["cloud in", total, C.ink],
        ["depth gate + workspace box", f[12], C.ink],
        ["colour filter", f[13], C.accent],
        ["arm self-filter", f[14], C.accent]
      ];
      rows.forEach(function (r, k) {
        var yy = y + k * 34;
        label(r[0], X, yy, C.mut, 10);
        bar(X, yy + 6, W - 66, 8, r[1] / total, r[2], 0.85);
        label(r[1].toLocaleString(), X + W, yy + 13, C.ink, 12, "right");
      });

      y += 4 * 34 + 18;
      g.strokeStyle = C.rule; g.beginPath();
      g.moveTo(X, y - 12); g.lineTo(X + W, y - 12); g.stroke();

      // count against the parked baseline, and the threshold that decides
      var count = f[14], base = f[15], diff = count - base, thr = meta[2];
      label("foreign points vs parked baseline", X, y + 6, C.mut, 10);
      var scale = Math.max(thr * 2.2, diff * 1.15, 1);
      bar(X, y + 12, W - 66, 10, diff / scale, diff >= thr ? C.signal : C.accent, 0.85);
      var tx = X + (W - 66) * thr / scale;
      g.strokeStyle = C.ink; g.lineWidth = 1.4;
      g.beginPath(); g.moveTo(tx, y + 8); g.lineTo(tx, y + 26); g.stroke();
      label("threshold " + thr, tx + 5, y + 36, C.ink, 9.5);
      label((diff > 0 ? "+" : "") + diff, X + W, y + 21, C.ink, 13, "right");

      y += 58;
      label("debounce", X, y + 6, C.mut, 10);
      for (var s = 0; s < meta[3]; s++) {
        g.fillStyle = s < f[16] ? C.signal : C.rule;
        g.fillRect(X + s * 20, y + 12, 14, 10);
      }
      label(Math.min(f[16], meta[3]) + " / " + meta[3] + " frames" +
            (f[16] > meta[3] ? "  ·  held " + f[16] : ""),
            X + 20 * meta[3] + 10, y + 21, C.ink, 11);

      y += 46;
      g.strokeStyle = C.rule; g.beginPath();
      g.moveTo(X, y); g.lineTo(X + W, y); g.stroke();
      y += 22;

      // the blind spot, which is the interesting part
      var near = f[9];
      label("obstacle to nearest link", X, y, C.mut, 10);
      if (near < 0) {
        label("no hand in the workspace", X, y + 18, C.mut, 12);
        y += 54;
        label("decision", X, y, C.mut, 10);
        g.fillStyle = C.mut;
        g.font = "500 20px ui-monospace, SFMono-Regular, Menlo, monospace";
        g.textAlign = "left";
        g.fillText(f[22].toUpperCase(), X, y + 26);
        label("baseline holding at " + f[15] + " foreign points", X, y + 46, C.mut, 10);
        y += 66;
        label("frame time", X, y, C.mut, 10);
        bar(X, y + 8, W - 66, 8, f[10] / (meta[4] * 1000), C.ink, 0.7);
        label(f[10].toFixed(1) + " ms", X + W, y + 17, C.ink, 13, "right");
        label("budget " + (meta[4] * 1000).toFixed(0) + " ms at " +
              Math.round(1 / meta[4]) + " Hz", X, y + 30, C.mut, 9.5);
        return;
      }
      var NW = W - 66, dmax = 0.5;
      bar(X, y + 8, NW, 8, near / dmax, near < 0.11 ? C.mut : C.accent, 0.85);
      var bx = X + NW * 0.11 / dmax;
      g.fillStyle = C.ink; g.globalAlpha = 0.18;
      g.fillRect(X, y + 8, bx - X, 8); g.globalAlpha = 1;
      g.strokeStyle = C.ink; g.lineWidth = 1.4;
      g.beginPath(); g.moveTo(bx, y + 4); g.lineTo(bx, y + 22); g.stroke();
      label("0.11 m", bx + 5, y + 32, C.ink, 9.5);
      label(near.toFixed(2) + " m", X + W, y + 17, C.ink, 13, "right");

      y += 54;
      label("decision", X, y, C.mut, 10);
      g.fillStyle = f[6] ? C.signal : C.mut;
      g.font = "500 20px ui-monospace, SFMono-Regular, Menlo, monospace";
      g.textAlign = "left";
      g.fillText(f[6] ? "OBSTACLE" : (near < 0.11 ? "MASKED AS ARM" : "CLEAR"), X, y + 26);
      if (f[6]) label("centroid error " + (f[8] * 100).toFixed(1) + " cm", X, y + 46, C.mut, 10);

      // the last few decisions, so a flicker is visible
      var HW = 3, hx = X + W - hist.length * HW;
      hist.forEach(function (h, k) {
        g.fillStyle = h ? C.signal : C.rule;
        g.fillRect(hx + k * HW, y + 8, HW - 1, 22);
      });

      y += 66;
      label("frame time", X, y, C.mut, 10);
      bar(X, y + 8, W - 66, 8, f[10] / (meta[4] * 1000), C.ink, 0.7);
      label(f[10].toFixed(1) + " ms", X + W, y + 17, C.ink, 13, "right");
      label("budget " + (meta[4] * 1000).toFixed(0) + " ms at " +
            Math.round(1 / meta[4]) + " Hz", X, y + 30, C.mut, 9.5);
    }

    function step(ts) {
      if (!live) return;
      requestAnimationFrame(step);
      if (asleep("reach")) return;
      if (ts - lastF < 110) return;                   // a shade under the node's 20 Hz
      // Real elapsed time, capped so a backgrounded tab does not teleport the
      // tool past an obstacle on the frame it comes back.
      var dt = lastF ? Math.min(0.25, (ts - lastF) / 1000) : 0.11;
      lastF = ts;
      try {
        var out = pyodide.runPython(
          "arm_frame(" + dt.toFixed(4) + "," + cur.u + "," + cur.v + "," +
          radius + ",2600," + (have ? "True" : "False") + ")");
        if (out) {
          f = out.toJs();
          links = f[18];
          hist.push(f[6]); if (hist.length > 40) hist.shift();
        }
      } catch (e) { /* leave the last frame up */ }
      paint();
      readEl.textContent = !f
        ? "loading"
        : !have
          ? f[22] + "  ·  " + f[14].toLocaleString() +
            " foreign points  ·  no hand in the workspace  ·  " + f[10].toFixed(1) + " ms"
          : (f[20] ? "PREEMPT: obstacle inside " + meta[6].toFixed(2) + " m of the tool"
             : f[6] ? "detected" : f[9] >= 0 && f[9] < 0.11 ? "inside the self-filter"
             : "not enough foreign points") +
            "  ·  " + f[22] + (f[23] ? "  [" + f[23] + "]" : "") + "  ·  " +
            f[9].toFixed(2) + " m from the arm  ·  " + f[10].toFixed(1) + " ms";
    }

    function place(clientX, clientY) {
      var b = cvn.getBoundingClientRect();
      var u = (clientX - b.left) / b.width * cvn._w;
      var v = (clientY - b.top) / b.height * cvn._h;
      // Only the camera plate is live, and when stacked that is the top
      // band rather than the left column.
      if (u > VIEW || v > VIEW_H) { have = false; return; }
      // Back through the plate's scale. These go to `arm_unproject`, which
      // works in the node's own image coordinates; handing it plate pixels
      // put the obstacle a few per cent of the frame up and to the left of
      // the cursor, everywhere except the top left corner where the two
      // happen to coincide.
      cur.u = u / KCAM; cur.v = v / KCAM; have = true;
    }
    cvn.addEventListener("mousemove", function (e) { place(e.clientX, e.clientY); });
    cvn.addEventListener("touchmove", function (e) {
      e.preventDefault(); place(e.touches[0].clientX, e.touches[0].clientY);
    }, { passive: false });
    cvn.addEventListener("mouseleave", function () { have = false; });
    cvn.addEventListener("wheel", function (e) {
      e.preventDefault();
      radius = Math.min(0.14, Math.max(0.03, radius - e.deltaY * 0.0001));
    }, { passive: false });

    return {
      start: function (m, mesh) {
        meta = m;
        chain = m[8];
        if (mesh && m[11] && m[12] && m[13]) {
          armMesh = makeArm(mesh, sink);
          cam3 = pinhole(m[11], m[12], m[13]);
        }
        t0 = performance.now();
        live = true; paint(); requestAnimationFrame(step);
      }
    };
  })();

  async function bootArm(pending, mesh) {
    var el = document.getElementById("arm");
    if (!el) return;
    try {
      log("loading the arm detector from " + ARM.repo + "…");
      // Started with everything else in boot(); by here they have landed.
      var texts = pending ? await Promise.all(pending)
                          : await Promise.all(ARM.files.map(fetchArmFile));
      for (var i = 0; i < ARM.files.length; i++) {
        var rel = ARM.files[i], txt = texts[i];
        pyodide.globals.set("__src", txt);
        pyodide.globals.set("__path", "/rr/" + rel);
        pyodide.runPython("arm_write(__path, __src)");
        log("  " + rel + "  " + txt.length.toLocaleString() + " bytes");
      }
      pyodide.globals.set("__path", "/rr/reactive_replanning_ur12e/__init__.py");
      pyodide.globals.set("__src", "");
      pyodide.runPython("arm_write(__path, __src)");
      var m = pyodide.runPython("arm_init(20260808)").toJs();
      arm.start(m, mesh);
      live("arm");
      log("detector online: threshold " + m[2] + " foreign points, " + m[3] +
          "-frame debounce, " + Math.round(1 / m[4]) + " Hz, preempt inside " +
          m[6] + " m of the tool", "ok");
    } catch (e) {
      log("arm detector unavailable: " + String(e && e.message || e)
          .split("\n").slice(-3).join(" | "), "err");
    }
  }

  /* ---------- interaction ------------------------------------------- */
  var painting = false;
  function cellAt(ev) {
    var b = cv.getBoundingClientRect();
    var pt = ev.touches ? ev.touches[0] : ev;
    return {
      c: Math.max(0, Math.min(COLS - 1, Math.floor((pt.clientX - b.left) / b.width * COLS))),
      r: Math.max(0, Math.min(ROWS - 1, Math.floor((pt.clientY - b.top) / b.height * ROWS)))
    };
  }
  function apply(p) {
    if (tool === "wall") { for (var d = 0; d < 4; d++) { var rr = p.r + (d >> 1), cc = p.c + (d & 1);
      if (rr < ROWS && cc < COLS) grid[rr * COLS + cc] = 1; } }
    else if (tool === "erase") { for (var e = -1; e <= 1; e++) for (var f = -1; f <= 1; f++) {
      var r2 = p.r + e, c2 = p.c + f;
      if (r2 > 0 && c2 > 0 && r2 < ROWS - 1 && c2 < COLS - 1) grid[r2 * COLS + c2] = 0; } }
    else if (tool === "start") { if (!grid[p.r * COLS + p.c]) start = p; }
    else if (tool === "goal") { if (!grid[p.r * COLS + p.c]) goal = p; }
    result = null; draw();
  }
  cv.addEventListener("mousedown", function (e) { painting = true; apply(cellAt(e)); });
  cv.addEventListener("mousemove", function (e) { if (painting) apply(cellAt(e)); });
  window.addEventListener("mouseup", function () { painting = false; });
  cv.addEventListener("touchstart", function (e) { e.preventDefault(); painting = true; apply(cellAt(e)); }, { passive: false });
  cv.addEventListener("touchmove", function (e) { e.preventDefault(); if (painting) apply(cellAt(e)); }, { passive: false });
  window.addEventListener("touchend", function () { painting = false; });

  function segGroup(attr, onPick) {
    document.querySelectorAll("[data-" + attr + "]").forEach(function (b) {
      b.addEventListener("click", function () {
        var sibs = b.parentElement.querySelectorAll(".seg__btn");
        sibs.forEach(function (s) { s.classList.remove("is-on"); s.setAttribute("aria-checked", "false"); });
        b.classList.add("is-on"); b.setAttribute("aria-checked", "true");
        onPick(b.getAttribute("data-" + attr));
      });
    });
  }
  segGroup("planner", function (v) {
    planner = v; result = null; draw();
    document.getElementById("planner-hint").textContent = HINTS[v];
  });
  segGroup("tool", function (v) { tool = v; });
  document.querySelectorAll("[data-preset]").forEach(function (b) {
    b.addEventListener("click", function () {
      PRESETS[b.getAttribute("data-preset")]();
      if (grid[start.r * COLS + start.c]) grid[start.r * COLS + start.c] = 0;
      if (grid[goal.r * COLS + goal.c]) grid[goal.r * COLS + goal.c] = 0;
      result = null; draw();
    });
  });
  document.getElementById("show-explored").addEventListener("change", function (e) {
    showExplored = e.target.checked; draw();
  });
  runBtn.addEventListener("click", run);



  PRESETS.rooms();
  draw();
  logEl.textContent = "reactive_autonomous_nav / browser runtime";

  /* Pyodide, numpy and the modules below them are about 24 MB, and this used to
     fetch all of it before the reader had done anything at all -- including a
     reader on cellular who opened the page, read the header and left. It is now
     deferred to the first sign of engagement: a scroll, a pointer, a key, or
     the plate coming into view.

     Not deferred all the way to a button press, because the arm is supposed
     to be alive when you reach it and the run button stays disabled until the
     runtime is up. Anyone who actually reads this page triggers it within a
     second; a preview crawler never does. */
  var booted = false;
  function bootOnce() {
    if (booted) return;
    booted = true;
    boot();
  }

  /* Triggered by *these* plates coming into view, and by pressing one of their
     own controls -- not by any interaction anywhere on the page. Watching for a
     global pointerdown was the obvious thing and was wrong: pressing a control
     in one of the vendored sections further down booted this runtime too, so a
     reader who only wanted the assembly demo paid for numpy twice. */
  if (window.IntersectionObserver) {
    var io = new IntersectionObserver(function (entries) {
      if (entries.some(function (en) { return en.isIntersecting; })) {
        io.disconnect();
        bootOnce();
      }
    }, { rootMargin: "300px" });
    [cv, document.getElementById("arm")].forEach(function (el) { if (el) io.observe(el); });
  } else {
    bootOnce();
  }
  ["#plan", "#reach"].forEach(function (sel) {
    var host = document.querySelector(sel);
    if (host) host.addEventListener("pointerdown", bootOnce, { once: true, passive: true });
  });
})();