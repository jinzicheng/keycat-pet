/*!
 * <keycat-typing> — 黑猫打字 · 键帽飞出效果
 * 无依赖 Web Component（Shadow DOM 隔离样式），真打字即出键帽。
 *
 * 用法：
 *   <keycat-typing></keycat-typing>
 *   <keycat-typing autoplay accent="#f6a72a"></keycat-typing>
 *   el.press('KeyA') / el.type('hello') / el.setActive(false)
 *
 * 事件：keycat:press  detail { code, key }
 */
(function () {
  'use strict';

  const NS = 'http://www.w3.org/2000/svg';

  let activeInstance = null;   // 同一页面只有一个实例接收真实键盘

  /* ---------------- 键盘布局（每行合计 15u） ---------------- */
  const ROWS = [
    [['`', 'Backquote', 1, true], ['1', 'Digit1'], ['2', 'Digit2'], ['3', 'Digit3'], ['4', 'Digit4'],
     ['5', 'Digit5'], ['6', 'Digit6'], ['7', 'Digit7'], ['8', 'Digit8'], ['9', 'Digit9'], ['0', 'Digit0'],
     ['-', 'Minus'], ['=', 'Equal'], ['⌫', 'Backspace', 2]],
    [['tab', 'Tab', 1.5], ['Q', 'KeyQ'], ['W', 'KeyW'], ['E', 'KeyE'], ['R', 'KeyR'], ['T', 'KeyT'],
     ['Y', 'KeyY'], ['U', 'KeyU'], ['I', 'KeyI'], ['O', 'KeyO'], ['P', 'KeyP'], ['[', 'BracketLeft'],
     [']', 'BracketRight'], ['\\', 'Backslash', 1.5]],
    [['caps', 'CapsLock', 1.75], ['A', 'KeyA'], ['S', 'KeyS'], ['D', 'KeyD'], ['F', 'KeyF'], ['G', 'KeyG'],
     ['H', 'KeyH'], ['J', 'KeyJ'], ['K', 'KeyK'], ['L', 'KeyL'], [';', 'Semicolon'], ["'", 'Quote'],
     ['⏎', 'Enter', 2.25, false, true]],
    [['shift', 'ShiftLeft', 2.25], ['Z', 'KeyZ'], ['X', 'KeyX'], ['C', 'KeyC'], ['V', 'KeyV'], ['B', 'KeyB'],
     ['N', 'KeyN'], ['M', 'KeyM'], [',', 'Comma'], ['.', 'Period'], ['/', 'Slash'], ['shift', 'ShiftRight', 2.75]],
    [['ctrl', 'ControlLeft', 1.5], ['alt', 'AltLeft', 1.5], ['cmd', 'MetaLeft', 1.5], ['', 'Space', 6],
     ['cmd', 'MetaRight', 1.5], ['alt', 'AltRight', 1.5], ['ctrl', 'ControlRight', 1.5]],
  ];

  /* 键盘顶面四角（viewBox 1080×1920 坐标）：后左、后右、前右、前左 */
  const KB = { bl: [250, 1276], br: [828, 1250], fr: [850, 1402], fl: [230, 1430] };

  const CAP = { w: 58, h: 53, r: 13 };   // 键帽尺寸（viewBox 单位）

  const LABEL = {};
  ROWS.forEach((row) => row.forEach((k) => { LABEL[k[1]] = k[0]; }));

  /* ---------------- 工具 ---------------- */
  const el = (name, attrs) => {
    const n = document.createElementNS(NS, name);
    if (attrs) for (const k in attrs) n.setAttribute(k, attrs[k]);
    return n;
  };
  const rnd = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  /* 四边形双线性插值：u 横向 0..1，v 纵向 0=后 1=前（带一点透视压缩） */
  function quad(u, v) {
    const t = Math.pow(v, 1.18);
    const { bl, br, fr, fl } = KB;
    const bx = bl[0] + (br[0] - bl[0]) * u;
    const by = bl[1] + (br[1] - bl[1]) * u;
    const fx = fl[0] + (fr[0] - fl[0]) * u;
    const fy = fl[1] + (fr[1] - fl[1]) * u;
    return [bx + (fx - bx) * t, by + (fy - by) * t];
  }

  /* ---------------- 场景 SVG ---------------- */
  const SCENE = `
<svg class="scene" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1080 1920" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
  <defs>
    <radialGradient id="bg" cx="52%" cy="34%" r="78%">
      <stop offset="0" stop-color="#ddd8c9"/>
      <stop offset="0.38" stop-color="#cfcabc"/>
      <stop offset="0.66" stop-color="#b7b4aa"/>
      <stop offset="0.86" stop-color="#a2a19b"/>
      <stop offset="1" stop-color="#8f8f8a"/>
    </radialGradient>
    <radialGradient id="halo" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="#fffaf0" stop-opacity="0.5"/>
      <stop offset="0.55" stop-color="#fdf6e6" stop-opacity="0.22"/>
      <stop offset="1" stop-color="#fdf6e6" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="haloStrong" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="#fffdf7" stop-opacity="0.97"/>
      <stop offset="0.5" stop-color="#fdf8ec" stop-opacity="0.82"/>
      <stop offset="0.78" stop-color="#fdf8ec" stop-opacity="0.3"/>
      <stop offset="1" stop-color="#fdf8ec" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="vig" cx="50%" cy="44%" r="70%">
      <stop offset="0.5" stop-color="#2b2a26" stop-opacity="0"/>
      <stop offset="1" stop-color="#2b2a26" stop-opacity="0.44"/>
    </radialGradient>
    <linearGradient id="desk" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#b7b2a4" stop-opacity="0"/>
      <stop offset="1" stop-color="#8e8879" stop-opacity="0.55"/>
    </linearGradient>
    <linearGradient id="slabTop" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#201d18"/>
      <stop offset="1" stop-color="#100e0b"/>
    </linearGradient>
    <radialGradient id="floorShadow" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="#3a382f" stop-opacity="0.55"/>
      <stop offset="1" stop-color="#3a382f" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="furGloss" cx="42%" cy="26%" r="62%">
      <stop offset="0" stop-color="#3a3a36" stop-opacity="0.9"/>
      <stop offset="0.55" stop-color="#22221f" stop-opacity="0.35"/>
      <stop offset="1" stop-color="#141312" stop-opacity="0"/>
    </radialGradient>
  </defs>

  <!-- 背景（transparent 模式下整组隐藏） -->
  <g class="bg">
    <rect width="1080" height="1920" fill="url(#bg)"/>
    <!-- 大块柔焦：左上压暗、右侧透光 -->
    <g opacity="0.55">
      <ellipse cx="150" cy="110" rx="450" ry="360" fill="#5f605d" opacity="0.72"/>
      <ellipse cx="40" cy="480" rx="320" ry="360" fill="#77776f" opacity="0.55"/>
      <ellipse cx="330" cy="40" rx="320" ry="210" fill="#83837d" opacity="0.5"/>
      <ellipse cx="620" cy="90" rx="290" ry="200" fill="#c9c3b2" opacity="0.45"/>
      <ellipse cx="800" cy="300" rx="360" ry="290" fill="#f2eddc" opacity="0.62"/>
      <ellipse cx="1000" cy="780" rx="300" ry="420" fill="#e2ddcb" opacity="0.4"/>
      <ellipse cx="110" cy="1200" rx="290" ry="330" fill="#8e8d86" opacity="0.5"/>
      <ellipse cx="920" cy="1420" rx="300" ry="260" fill="#a9a79d" opacity="0.4"/>
      <ellipse cx="360" cy="1600" rx="360" ry="240" fill="#b5b1a4" opacity="0.32"/>
      <ellipse cx="600" cy="1850" rx="420" ry="220" fill="#9a988f" opacity="0.3"/>
    </g>
    <rect width="1080" height="1920" fill="url(#vig)"/>
    <!-- 桌面（很浅的一层，别做出硬边） -->
    <rect y="1230" width="1080" height="690" fill="url(#desk)"/>
    <ellipse cx="540" cy="1420" rx="430" ry="105" fill="url(#floorShadow)" opacity="0.75"/>
  </g>
  <!-- 猫背后的光晕：透明模式也留着，黑猫压在白底/深底上都有分离度 -->
  <ellipse class="halo" cx="560" cy="900" rx="470" ry="420" fill="url(#halo)"/>
  <ellipse class="halo-strong" cx="540" cy="1010" rx="390" ry="450" fill="url(#haloStrong)"/>

  <!-- 猫 -->
  <g id="cat">
    <g id="tail" style="transform-box:fill-box;transform-origin:12% 88%">
      <path d="M684 1206 C 776 1210 824 1150 826 1072"
            fill="none" stroke="#141312" stroke-width="56" stroke-linecap="round"/>
    </g>
    <g id="body" style="transform-box:fill-box;transform-origin:50% 100%">
      <path d="M392 930 C 380 1060 368 1210 368 1290 C 368 1330 424 1348 540 1348
               C 656 1348 712 1330 712 1290 C 712 1210 700 1060 688 930 Z" fill="#141312"/>
    </g>
    <g id="head" style="transform-box:fill-box;transform-origin:50% 100%">
      <path d="M400 760 L 414 646 L 502 712 Z" fill="#141312" stroke="#141312" stroke-width="26" stroke-linejoin="round"/>
      <path d="M680 760 L 666 646 L 578 712 Z" fill="#141312" stroke="#141312" stroke-width="26" stroke-linejoin="round"/>
      <path d="M540 688 C 648 688 716 742 716 828 C 716 920 648 972 540 972
               C 432 972 364 920 364 828 C 364 742 432 688 540 688 Z" fill="#141312"/>
      <path d="M540 688 C 648 688 716 742 716 828 C 716 920 648 972 540 972
               C 432 972 364 920 364 828 C 364 742 432 688 540 688 Z" fill="url(#furGloss)" opacity="0.55"/>
      <!-- 眼睛 -->
      <g id="eyeL" class="eye" style="transform-box:fill-box;transform-origin:50% 50%">
        <ellipse cx="474" cy="842" rx="58" ry="63" fill="#cdf23a"/>
        <ellipse class="pupil" cx="474" cy="848" rx="22" ry="42" fill="#0b0b0b"/>
        <circle cx="457" cy="818" r="11" fill="#ffffff" opacity="0.92"/>
      </g>
      <g id="eyeR" class="eye" style="transform-box:fill-box;transform-origin:50% 50%">
        <ellipse cx="606" cy="842" rx="58" ry="63" fill="#cdf23a"/>
        <ellipse class="pupil" cx="606" cy="848" rx="22" ry="42" fill="#0b0b0b"/>
        <circle cx="589" cy="818" r="11" fill="#ffffff" opacity="0.92"/>
      </g>
      <!-- 胡须 -->
      <g stroke="#f1ecdf" stroke-width="4" stroke-linecap="round" opacity="0.78">
        <path d="M420 908 L 332 890"/><path d="M418 930 L 324 934"/><path d="M424 952 L 336 976"/>
        <path d="M660 908 L 748 890"/><path d="M662 930 L 756 934"/><path d="M656 952 L 744 976"/>
      </g>
      <g fill="#f1ecdf" opacity="0.65">
        <circle cx="436" cy="900" r="3"/><circle cx="432" cy="922" r="3"/><circle cx="440" cy="944" r="3"/>
        <circle cx="644" cy="900" r="3"/><circle cx="648" cy="922" r="3"/><circle cx="640" cy="944" r="3"/>
      </g>
    </g>
  </g>

  <!-- 键盘 -->
  <g id="kb">
    <g id="kbSlab"></g>
    <g id="kbKeys"></g>
  </g>

  <!-- 前爪（只露出压在键上的那一截） -->
  <g id="armL" class="arm" style="transform-box:fill-box;transform-origin:50% 0%">
    <path d="M452 1210 C 450 1260 452 1296 454 1316" fill="none" stroke="#141312" stroke-width="76" stroke-linecap="round"/>
    <path d="M430 1330 L 430 1312 M 454 1338 L 454 1318 M 478 1330 L 478 1312"
          stroke="#4a483f" stroke-width="4.5" stroke-linecap="round" opacity="0.42"/>
  </g>
  <g id="armR" class="arm" style="transform-box:fill-box;transform-origin:50% 0%">
    <path d="M628 1210 C 630 1260 628 1296 626 1316" fill="none" stroke="#141312" stroke-width="76" stroke-linecap="round"/>
    <path d="M602 1330 L 602 1312 M 626 1338 L 626 1318 M 650 1330 L 650 1312"
          stroke="#4a483f" stroke-width="4.5" stroke-linecap="round" opacity="0.42"/>
  </g>

  <!-- 键帽层 -->
  <g id="caps"></g>

  <!-- 颗粒 -->
</svg>`;

  /* ---------------- 灰猫场景（果果：灰蓝长毛猫） ---------------- */
  const SCENE_GRAY = `
<svg class="scene" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1080 1920" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
  <defs>
    <radialGradient id="bg" cx="52%" cy="34%" r="78%">
      <stop offset="0" stop-color="#ddd8c9"/>
      <stop offset="0.38" stop-color="#cfcabc"/>
      <stop offset="0.66" stop-color="#b7b4aa"/>
      <stop offset="0.86" stop-color="#a2a19b"/>
      <stop offset="1" stop-color="#8f8f8a"/>
    </radialGradient>
    <radialGradient id="halo" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="#fffaf0" stop-opacity="0.5"/>
      <stop offset="0.55" stop-color="#fdf6e6" stop-opacity="0.22"/>
      <stop offset="1" stop-color="#fdf6e6" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="haloStrong" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="#fffdf7" stop-opacity="0.97"/>
      <stop offset="0.5" stop-color="#fdf8ec" stop-opacity="0.82"/>
      <stop offset="0.78" stop-color="#fdf8ec" stop-opacity="0.3"/>
      <stop offset="1" stop-color="#fdf8ec" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="vig" cx="50%" cy="44%" r="70%">
      <stop offset="0.5" stop-color="#2b2a26" stop-opacity="0"/>
      <stop offset="1" stop-color="#2b2a26" stop-opacity="0.44"/>
    </radialGradient>
    <linearGradient id="desk" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#b7b2a4" stop-opacity="0"/>
      <stop offset="1" stop-color="#8e8879" stop-opacity="0.55"/>
    </linearGradient>
    <linearGradient id="slabTop" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#201d18"/>
      <stop offset="1" stop-color="#100e0b"/>
    </linearGradient>
    <radialGradient id="floorShadow" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="#3a382f" stop-opacity="0.55"/>
      <stop offset="1" stop-color="#3a382f" stop-opacity="0"/>
    </radialGradient>
    <!-- 灰毛的明暗 -->
    <linearGradient id="furBody" x1="0.2" y1="0" x2="0.8" y2="1">
      <stop offset="0" stop-color="#b9b9bf"/>
      <stop offset="0.45" stop-color="#a6a6ac"/>
      <stop offset="1" stop-color="#909096"/>
    </linearGradient>
    <linearGradient id="furHead" x1="0.25" y1="0" x2="0.75" y2="1">
      <stop offset="0" stop-color="#c2c2c8"/>
      <stop offset="0.55" stop-color="#adadb3"/>
      <stop offset="1" stop-color="#97979d"/>
    </linearGradient>
    <radialGradient id="furGloss" cx="40%" cy="22%" r="62%">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.5"/>
      <stop offset="0.5" stop-color="#ffffff" stop-opacity="0.12"/>
      <stop offset="1" stop-color="#ffffff" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="belly" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#d8d5cd" stop-opacity="0.85"/>
      <stop offset="1" stop-color="#d8d5cd" stop-opacity="0"/>
    </linearGradient>

    <!-- 胸口白毛：不是纯白，压暖压灰，自上而下再暗一点 -->
    <linearGradient id="chestFur" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#f4f1ea"/>
      <stop offset="0.45" stop-color="#eae5da"/>
      <stop offset="1" stop-color="#d8d1c3"/>
    </linearGradient>
    <!-- 下巴白毛：明显比胸口灰一档、暖一点，往下淡出 -->
    <linearGradient id="chinFur" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#d3ccc0" stop-opacity="1"/>
      <stop offset="0.5" stop-color="#dcd6ca" stop-opacity="0.8"/>
      <stop offset="1" stop-color="#e9e4d9" stop-opacity="0"/>
    </linearGradient>
    <!-- 白/灰交界用这个模糊做羽化，模拟毛的过渡 -->
    <filter id="furEdge" x="-25%" y="-25%" width="150%" height="150%">
      <feGaussianBlur stdDeviation="5"/>
    </filter>
    <!-- 更外一层、更淡的羽化，让白毛边缘再散开一点 -->
    <filter id="furEdgeSoft" x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur stdDeviation="13"/>
    </filter>
    <!-- 白毛内部的杂色斑块用这个大羽化，看不出形状边界 -->
    <filter id="furMottle" x="-40%" y="-40%" width="180%" height="180%">
      <feGaussianBlur stdDeviation="22"/>
    </filter>
  </defs>

  <!-- 背景（transparent 模式下整组隐藏） -->
  <g class="bg">
    <rect width="1080" height="1920" fill="url(#bg)"/>
    <g opacity="0.55">
      <ellipse cx="150" cy="110" rx="450" ry="360" fill="#5f605d" opacity="0.72"/>
      <ellipse cx="40" cy="480" rx="320" ry="360" fill="#77776f" opacity="0.55"/>
      <ellipse cx="330" cy="40" rx="320" ry="210" fill="#83837d" opacity="0.5"/>
      <ellipse cx="620" cy="90" rx="290" ry="200" fill="#c9c3b2" opacity="0.45"/>
      <ellipse cx="800" cy="300" rx="360" ry="290" fill="#f2eddc" opacity="0.62"/>
      <ellipse cx="1000" cy="780" rx="300" ry="420" fill="#e2ddcb" opacity="0.4"/>
      <ellipse cx="110" cy="1200" rx="290" ry="330" fill="#8e8d86" opacity="0.5"/>
      <ellipse cx="920" cy="1420" rx="300" ry="260" fill="#a9a79d" opacity="0.4"/>
      <ellipse cx="360" cy="1600" rx="360" ry="240" fill="#b5b1a4" opacity="0.32"/>
      <ellipse cx="600" cy="1850" rx="420" ry="220" fill="#9a988f" opacity="0.3"/>
    </g>
    <rect width="1080" height="1920" fill="url(#vig)"/>
    <rect y="1230" width="1080" height="690" fill="url(#desk)"/>
    <ellipse cx="540" cy="1420" rx="430" ry="105" fill="url(#floorShadow)" opacity="0.75"/>
  </g>
  <ellipse class="halo" cx="560" cy="900" rx="470" ry="420" fill="url(#halo)"/>
  <ellipse class="halo-strong" cx="540" cy="1010" rx="390" ry="450" fill="url(#haloStrong)"/>

  <!-- 猫：果果 -->
  <g id="cat">
    <!-- 蓬松尾巴 -->
    <g id="tail" style="transform-box:fill-box;transform-origin:12% 88%">
      <path d="M676 1214 C 784 1226 846 1150 844 1058 C 843 1010 820 982 796 990"
            fill="none" stroke="#a6a6ac" stroke-width="60" stroke-linecap="round"/>
      <ellipse cx="846" cy="1046" rx="30" ry="40" fill="#b2b2b8" transform="rotate(18 846 1046)"/>
      <ellipse cx="836" cy="1116" rx="26" ry="34" fill="#a0a0a6" transform="rotate(8 836 1116)"/>
      <ellipse cx="800" cy="1172" rx="30" ry="26" fill="#b2b2b8"/>
    </g>

    <!-- 身体 -->
    <g id="body" style="transform-box:fill-box;transform-origin:50% 100%">
      <path d="M382 930 C 368 1060 356 1210 356 1290 C 356 1332 418 1350 540 1350
               C 662 1350 724 1332 724 1290 C 724 1210 712 1060 698 930 Z" fill="url(#furBody)"/>
      <path d="M540 1010 C 606 1010 652 1086 652 1200 C 652 1300 606 1350 540 1350
               C 474 1350 428 1300 428 1200 C 428 1086 474 1010 540 1010 Z" fill="url(#belly)" opacity="0.45"/>
    </g>

    <!-- 头 -->
    <g id="head" style="transform-box:fill-box;transform-origin:50% 100%">
      <!-- 耳朵 -->
      <path d="M404 776 L 420 640 L 512 716 Z" fill="#9d9da3" stroke="#9d9da3" stroke-width="26" stroke-linejoin="round"/>
      <path d="M676 776 L 660 640 L 568 716 Z" fill="#9d9da3" stroke="#9d9da3" stroke-width="26" stroke-linejoin="round"/>
      <path d="M428 754 L 436 676 L 492 720 Z" fill="#d9a3a8"/>
      <path d="M652 754 L 644 676 L 588 720 Z" fill="#d9a3a8"/>

      <!-- 脸颊毛缕：基部在脸颊、梢部往下扫，左右严格镜像 -->
      <g fill="#b4b4ba">
        <path d="M367.2 804.1 Q344.5 822.6 331 852 Q362.2 843.4 384 823.9Z"/>
        <path d="M360.1 822.8 Q331.9 845 314.8 880.7 Q353.2 871 380.4 847.6Z"/>
        <path d="M356.9 843.6 Q326.1 870.8 308.7 912.5 Q351.7 898.6 381.3 870Z"/>
        <path d="M357.7 866 Q329.1 898.1 316.5 943.7 Q359.5 923.9 386.6 890.6Z"/>
        <path d="M363.4 890.7 Q344.6 924.2 343.2 967.1 Q378 942 395.2 907.5Z"/>
        <path d="M374.7 916.1 Q368.7 947 380.1 980.7 Q401.9 952.5 406.2 921.4Z"/>
        <path d="M392.7 940 Q398.5 965.3 418.3 986.9 Q425 958.4 417.8 933.5Z"/>
        <path d="M712.8 804.1 Q735.5 822.6 749 852 Q717.8 843.4 696 823.9Z"/>
        <path d="M719.9 822.8 Q748.1 845 765.2 880.7 Q726.8 871 699.6 847.6Z"/>
        <path d="M723.1 843.6 Q753.9 870.8 771.3 912.5 Q728.3 898.6 698.7 870Z"/>
        <path d="M722.3 866 Q750.9 898.1 763.5 943.7 Q720.5 923.9 693.4 890.6Z"/>
        <path d="M716.6 890.7 Q735.4 924.2 736.8 967.1 Q702 942 684.8 907.5Z"/>
        <path d="M705.3 916.1 Q711.3 947 699.9 980.7 Q678.1 952.5 673.8 921.4Z"/>
        <path d="M687.3 940 Q681.5 965.3 661.7 986.9 Q655 958.4 662.2 933.5Z"/>
      </g>

      <!-- 脸 -->
      <path d="M540 700 C 656 700 730 762 730 852 C 730 950 656 1006 540 1006
               C 424 1006 350 950 350 852 C 350 762 424 700 540 700 Z" fill="url(#furHead)"/>
      <path d="M540 700 C 656 700 730 762 730 852 C 730 950 656 1006 540 1006
               C 424 1006 350 950 350 852 C 350 762 424 700 540 700 Z" fill="url(#furGloss)" opacity="0.7"/>

      <!-- 白色下巴 + 胸口毛
           两层白，颜色刻意不同：
             · 下巴偏暖偏暗（#efeae0），往下淡出
             · 胸口偏亮，并且自上而下微微变暗（chestFur 渐变）
           两层整体套 furEdge 模糊，所以白毛和灰毛的交界是渐变过渡，不是硬边。
           左右仍按 x' = 1080 - x 严格镜像。 -->
      <g>
        <!-- 外层：淡白、大羽化，白毛往灰毛里散开的那一圈 -->
        <g filter="url(#furEdgeSoft)" opacity="0.75">
          <path d="M540 956
                   C 556 958 568 966 578 980
                   C 600 1010 616 1052 626 1100
                   C 634 1140 638 1190 640 1240
                   L 640 1280 L 440 1280 L 440 1240
                   C 442 1190 446 1140 454 1100
                   C 464 1052 480 1010 502 980
                   C 512 966 524 958 540 956 Z" fill="#f2eee6"/>
        </g>
        <!-- 内层：胸口白（渐变），小羽化 -->
        <g filter="url(#furEdge)">
          <path d="M540 956
                   C 556 958 568 966 578 980
                   C 600 1010 616 1052 626 1100
                   C 634 1140 638 1190 640 1240
                   L 640 1280 L 440 1280 L 440 1240
                   C 442 1190 446 1140 454 1100
                   C 464 1052 480 1010 502 980
                   C 512 966 524 958 540 956 Z" fill="url(#chestFur)"/>

          <!-- 白毛内部的杂色斑：深浅不一的暖灰，把纯色打散 -->
          <g filter="url(#furMottle)">
            <ellipse cx="516" cy="1016" rx="48" ry="32" fill="#dfd8c9" opacity="0.55"/>
            <ellipse cx="578" cy="1058" rx="42" ry="36" fill="#cec7b7" opacity="0.5"/>
            <ellipse cx="502" cy="1116" rx="46" ry="42" fill="#e8e2d5" opacity="0.55"/>
            <ellipse cx="592" cy="1172" rx="40" ry="38" fill="#d5cdbd" opacity="0.45"/>
            <ellipse cx="524" cy="1216" rx="54" ry="44" fill="#e2dbcc" opacity="0.5"/>
            <ellipse cx="566" cy="1000" rx="30" ry="22" fill="#f2eee6" opacity="0.6"/>
          </g>

          <!-- 下巴那层白：比胸口灰一档，压在最上面 -->
          <path d="M540 956
                   C 556 958 568 966 578 980
                   C 598 1008 610 1046 618 1090
                   L 462 1090
                   C 470 1046 482 1008 502 980
                   C 512 966 524 958 540 956 Z" fill="url(#chinFur)"/>
        </g>
      </g>

      <!-- 眼睛 -->
      <g id="eyeL" class="eye" style="transform-box:fill-box;transform-origin:50% 50%">
        <ellipse cx="472" cy="858" rx="62" ry="66" fill="#b9c46e"/>
        <ellipse class="pupil" cx="472" cy="864" rx="25" ry="47" fill="#17170f"/>
        <circle cx="455" cy="832" r="12" fill="#ffffff" opacity="0.9"/>
      </g>
      <g id="eyeR" class="eye" style="transform-box:fill-box;transform-origin:50% 50%">
        <ellipse cx="608" cy="858" rx="62" ry="66" fill="#b9c46e"/>
        <ellipse class="pupil" cx="608" cy="864" rx="25" ry="47" fill="#17170f"/>
        <circle cx="591" cy="832" r="12" fill="#ffffff" opacity="0.9"/>
      </g>

      <!-- 鼻子 + 嘴 -->
      <path d="M540 918 L 522 934 C 528 948 552 948 558 934 Z" fill="#d99aa0"/>
      <path d="M540 946 L 540 956" stroke="#8a8a90" stroke-width="3.4" stroke-linecap="round"/>
      <path d="M540 956 C 528 968 512 962 508 952" fill="none" stroke="#8a8a90" stroke-width="3.4" stroke-linecap="round"/>
      <path d="M540 956 C 552 968 568 962 572 952" fill="none" stroke="#8a8a90" stroke-width="3.4" stroke-linecap="round"/>

      <!-- 胡须：每侧 3 根，同一原点扇形散开，左右严格镜像 -->
      <g stroke="#fbfaf6" stroke-width="3.6" stroke-linecap="round" fill="none" opacity="0.92">
        <path d="M416 910 Q366.5 889.4 313.1 884.4"/>
        <path d="M416 936 Q356 936 296 936"/>
        <path d="M416 962 Q366.5 982.6 313.1 987.6"/>
        <path d="M664 910 Q713.5 889.4 766.9 884.4"/>
        <path d="M664 936 Q724 936 784 936"/>
        <path d="M664 962 Q713.5 982.6 766.9 987.6"/>
      </g>
      <g fill="#fbfaf6" opacity="0.7">
        <circle cx="430" cy="908" r="3"/><circle cx="426" cy="932" r="3"/><circle cx="434" cy="956" r="3"/>
        <circle cx="650" cy="908" r="3"/><circle cx="654" cy="932" r="3"/><circle cx="646" cy="956" r="3"/>
      </g>
    </g>
  </g>

  <!-- 键盘 -->
  <g id="kb">
    <g id="kbSlab"></g>
    <g id="kbKeys"></g>
  </g>

  <!-- 前爪（比身体略深，能看出是四肢；白手套） -->
  <g id="armL" class="arm" style="transform-box:fill-box;transform-origin:50% 0%">
    <path d="M452 1140 C 450 1230 452 1290 454 1318" fill="none" stroke="#94949a" stroke-width="68" stroke-linecap="round"/>
    <ellipse cx="454" cy="1318" rx="38" ry="32" fill="#f4f2ee"/>
    <path d="M434 1330 L 434 1314 M 454 1336 L 454 1318 M 474 1330 L 474 1314"
          stroke="#c3bdb2" stroke-width="4" stroke-linecap="round" opacity="0.8"/>
  </g>
  <g id="armR" class="arm" style="transform-box:fill-box;transform-origin:50% 0%">
    <path d="M628 1140 C 630 1230 628 1290 626 1318" fill="none" stroke="#94949a" stroke-width="68" stroke-linecap="round"/>
    <ellipse cx="626" cy="1318" rx="38" ry="32" fill="#f4f2ee"/>
    <path d="M606 1330 L 606 1314 M 626 1336 L 626 1318 M 646 1330 L 646 1314"
          stroke="#c3bdb2" stroke-width="4" stroke-linecap="round" opacity="0.8"/>
  </g>

  <!-- 键帽层 -->
  <g id="caps"></g>

  <!-- 颗粒 -->
</svg>`;

  /* ---------------- 样式 ---------------- */
  const CSS = `
    :host {
      display: block;
      position: relative;
      width: 100%;
      height: 100%;
      min-height: 120px;
      overflow: hidden;
      background: #cfcab9;
      -webkit-tap-highlight-color: transparent;
      touch-action: manipulation;
    }
    :host([transparent]) { background: transparent; }
    :host([transparent]) .bg { display: none; }
    :host([transparent]) .halo { display: none; }
    :host([transparent]) .halo-strong { display: block; }
    .halo-strong { display: none; }
    /* 裸模式：桌面宠物用，连光晕都不要，只剩猫本身（窗口全透明） */
    :host([bare]) { background: transparent; }
    :host([bare]) .bg,
    :host([bare]) .halo,
    :host([bare]) .halo-strong { display: none; }
    .scene { display: block; width: 100%; height: 100%; }
    #caps { pointer-events: none; }
    .cap { will-change: transform, opacity; }

    .eye, .arm, #head, #body, #tail { transition: transform 110ms ease-out; }

    /* 键帽飞行轨迹。
     * 以前用 element.animate()（Web Animations）驱动，窗口失焦时那条时间轴会被
     * Chromium 挂起，键帽就永远停在 0%（opacity:0）——表现是「点了窗口才动」。
     * 现在改成声明式 CSS 动画：只要渲染进程还在跑样式/合成，它就会走。
     * 每颗键帽的位移/旋转通过 CSS 变量注入，缓动按段写在关键帧上。 */
    @keyframes kc-cap-fly {
      0% {
        transform: translate(0px, 0px) rotate(0deg) scale(.35);
        opacity: 0;
        animation-timing-function: cubic-bezier(.18, .9, .3, 1.32);
      }
      10% {
        transform: translate(var(--x1), var(--y1)) rotate(var(--r1)) scale(1.16);
        opacity: 1;
        animation-timing-function: ease-out;
      }
      34% {
        transform: translate(var(--x2), var(--y2)) rotate(var(--r2)) scale(1.02);
        opacity: 1;
        animation-timing-function: linear;
      }
      72% {
        transform: translate(var(--x3), var(--y3)) rotate(var(--r3)) scale(.99);
        opacity: 1;
        animation-timing-function: ease-in;
      }
      100% {
        transform: translate(var(--x4), var(--y4)) rotate(var(--r4)) scale(.94);
        opacity: 0;
      }
    }
    .cap.fly { animation: kc-cap-fly var(--dur, 1600ms) linear forwards; }

    @media (prefers-reduced-motion: reduce) {
      .cap { display: none; }
    }
  `;

  /* ---------------- 音效（WebAudio 合成，不加载任何音频文件） ---------------- */
  function createClicker() {
    let ctx = null, master = null;

    function ensure() {
      if (ctx) {
        if (ctx.state === 'suspended') ctx.resume();
        return ctx;
      }
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      try {
        ctx = new AC();
      } catch (_) { return null; }
      master = ctx.createGain();
      master.gain.value = 1;
      master.connect(ctx.destination);
      return ctx;
    }

    return {
      /* v: 力度 0.6~1.4；重键（空格/回车）更闷更响 */
      click(v) {
        const c = ensure();
        if (!c) return;
        const t = c.currentTime + 0.001;

        // 1) 高频噪声瞬态 = 键帽碰撞的"咔"
        const n = Math.max(1, Math.floor(c.sampleRate * 0.028));
        const buf = c.createBuffer(1, n, c.sampleRate);
        const ch = buf.getChannelData(0);
        for (let i = 0; i < n; i++) {
          const k = 1 - i / n;
          ch[i] = (Math.random() * 2 - 1) * k * k * k;
        }
        const src = c.createBufferSource();
        src.buffer = buf;
        const bp = c.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 1700 + Math.random() * 1900;
        bp.Q.value = 1.1;
        const hp = c.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 850;
        const g1 = c.createGain();
        g1.gain.value = 0.55 * v;
        src.connect(bp); bp.connect(hp); hp.connect(g1); g1.connect(master);
        src.start(t);

        // 2) 低频"笃" = 键程到底的闷响
        const o = c.createOscillator();
        o.type = 'sine';
        const f0 = (200 + Math.random() * 70) * (v > 1 ? 0.72 : 1);
        o.frequency.setValueAtTime(f0, t);
        o.frequency.exponentialRampToValueAtTime(f0 * 0.42, t + 0.05);
        const g2 = c.createGain();
        g2.gain.setValueAtTime(0.0001, t);
        g2.gain.exponentialRampToValueAtTime(0.24 * v, t + 0.003);
        g2.gain.exponentialRampToValueAtTime(0.0001, t + 0.062);
        o.connect(g2); g2.connect(master);
        o.start(t); o.stop(t + 0.075);
      },
      setVolume(x) { if (master) master.gain.value = Math.max(0, Math.min(1, x)); },
      resume() { ensure(); },
    };
  }

  const CLICK = createClicker();

  /* ---------------- 组件 ----------------
   * KeycatScene 是纯 JS 场景，挂到任意宿主元素上（扩展/框架里用，不依赖自定义元素）
   * KeycatTyping 是它的自定义元素外壳（<keycat-typing>）
   */
  class KeycatScene {
    constructor(host, opts) {
      this.host = host;
      this.opts = Object.assign({ listen: true, transparent: false, sound: false, volume: 0.9, variant: 'black' }, opts || {});
      this._sound = !!this.opts.sound;
      this._volume = this.opts.volume;
      if (this.opts.transparent) host.setAttribute('transparent', '');
      this._variant = this.opts.variant || host.getAttribute('variant') || 'black';
      if (this._variant === 'gray') host.setAttribute('variant', 'gray');

      const root = host.attachShadow({ mode: 'open' });
      this._root = root;

      const style = document.createElement('style');
      style.textContent = CSS;
      root.appendChild(style);

      const wrap = document.createElement('div');
      wrap.style.cssText = 'position:absolute;inset:0';
      // 用 DOMParser 而不是 innerHTML：页面开 Trusted Types 也不会被拦
      let sceneNode = null;
      try {
        const src = this._variant === 'gray' ? SCENE_GRAY : SCENE;
        const doc = new DOMParser().parseFromString(src, 'image/svg+xml');
        const root = doc.documentElement;
        if (root && !root.querySelector('parsererror') && root.nodeName.toLowerCase() === 'svg') {
          sceneNode = document.importNode(root, true);
        }
      } catch (_) { sceneNode = null; }
      if (sceneNode) wrap.appendChild(sceneNode);
      else wrap.innerHTML = this._variant === 'gray' ? SCENE_GRAY : SCENE;   // 兜底
      root.appendChild(wrap);

      this._svg = root.querySelector('.scene');
      this._caps = root.querySelector('#caps');
      this._keys = new Map();      // code -> { el, cx, cy, u }
      this._live = [];             // 飞行中的键帽
      this._capPool = [];          // 复用键帽节点，避免每次按键创建/销毁 DOM
      this._state = 'idle';        // idle / typing / combo / rest
      this._held = Object.create(null); // code -> { k, timer, at }
      this._comboCount = 0;
      this._lastInputAt = 0;
      this._special = '';
      this._specialUntil = 0;
      this._active = false;
      this._visible = true;
      this._autoTimer = 0;
      this._reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
      this._pointer = { x: 0.5, y: 0.5 };
      this._frames = 0;            // 已渲染帧数（排查「渲染层停摆」用）
      this._lastFrame = 0;
      this._lastDraw = 0;          // 上次真正绘制的时间（限帧用）
      this._rafOk = 0;             // 最近一次 rAF 回调时间，看门狗据此判断 rAF 是否还活着
      this._t0 = 0;
      this._energy = 0;          // 真实按键带来的短时兴奋度，会自然衰减
      this._lastTickAt = 0;
      this._tick = this._tick.bind(this);
      this._rafTick = (ts) => { this._rafOk = ts; this._tick(ts); };

      this._accent = host.getAttribute('accent') || '#f6a72a';
      this._buildKeyboard();
      this._applyAccent(this._accent);
      this._applyViewBox();
      this._cache();
      this._bind();
    }

    /* 透明/裸模式（做覆盖层、桌宠用）：裁掉画布留白，只留猫和键盘 */
    _applyViewBox() {
      if (!this._svg) return;
      const crop = this.host.hasAttribute('transparent') || this.host.hasAttribute('bare');
      this._svg.setAttribute('viewBox', crop ? '130 540 820 1020' : '0 0 1080 1920');
    }

    _applyAccent(color) {
      if (!this._accentKeys) return;
      this._accentKeys.forEach((p) => p.setAttribute('fill', color));
    }

    setAccent(color) { this._accent = color; this._applyAccent(color); }

    /* ---------- 声音开关 ---------- */
    setSound(on) {
      this._sound = !!on;
      if (this._sound) CLICK.resume();
      return this._sound;
    }
    isSoundOn() { return this._sound; }
    setVolume(x) {
      this._volume = Math.max(0, Math.min(1, +x || 0));
      CLICK.setVolume(this._volume);
    }

    /* ---------- 外部控制瞳孔方向 ----------
     * 桌宠场景里鼠标可能不在窗口内，由主进程把全局坐标送进来。
     * nx / ny 取 -1..1（-1 左/上，1 右/下）
     */
    setPointer(nx, ny) {
      this._pointer = {
        x: clamp(0.5 + (nx || 0) * 0.5, 0, 1),
        y: clamp(0.5 + (ny || 0) * 0.5, 0, 1),
      };
    }

    /* 进入页面后调用：开始眨眼/呼吸，并按需接管真实键盘 */
    start() {
      if (this._started) return;
      this._started = true;
      this._blinkLoop();
      this._breathe();
      this._watchdog();
      if (this.opts.listen) this.setActive(true);
      if (this.host.hasAttribute('autoplay')) this.startAutoplay();
    }

    destroy() {
      this.setActive(false);
      if (activeInstance === this) activeInstance = null;
      clearTimeout(this._autoTimer);
      clearTimeout(this._blinkTimer);
      clearInterval(this._wd);
      cancelAnimationFrame(this._raf);
      this.releaseAll();
      for (const g of this._live.slice()) this._recycleCap(g);
      this._capPool.length = 0;
      window.removeEventListener('pointermove', this._onPointer);
      document.removeEventListener('visibilitychange', this._onVis);
      if (this._io) this._io.disconnect();
      this._started = false;
    }

    /* ---------- 构建键盘 ---------- */
    _buildKeyboard() {
      const slab = this._svg.querySelector('#kbSlab');
      const keysG = this._svg.querySelector('#kbKeys');
      const { bl, br, fr, fl } = KB;
      const top = el('polygon', {
        points: [bl, br, fr, fl].map((p) => p.join(',')).join(' '),
        fill: 'url(#slabTop)',
      });
      const face = el('polygon', {
        points: [fl, fr, [fr[0], fr[1] + 26], [fl[0], fl[1] + 26]].map((p) => p.join(',')).join(' '),
        fill: '#0a0908',
      });
      const faceL = el('polygon', {
        points: [bl, fl, [fl[0], fl[1] + 26], [bl[0], bl[1] + 20]].map((p) => p.join(',')).join(' '),
        fill: '#080706',
      });
      slab.append(top, face, faceL);

      const rows = ROWS.length;
      const v0 = 0.16, v1 = 0.86;
      const rowH = (v1 - v0) / rows;
      const U0 = 0.028, U1 = 0.972;

      ROWS.forEach((row, r) => {
        let x = 0;
        const total = row.reduce((s, k) => s + (k[2] || 1), 0);
        row.forEach((k) => {
          const w = k[2] || 1;
          const u0 = U0 + (x / total) * (U1 - U0);
          const u1 = U0 + ((x + w) / total) * (U1 - U0);
          x += w;
          const accent = k[3] || k[4];
          const uPad = 0.004, vPad = 0.007;
          const rv0 = v0 + r * rowH + vPad, rv1 = v0 + (r + 1) * rowH - vPad;
          const pts = [
            quad(u0 + uPad, rv0), quad(u1 - uPad, rv0),
            quad(u1 - uPad, rv1), quad(u0 + uPad, rv1),
          ];
          const poly = el('polygon', {
            points: pts.map((p) => p.map((n) => n.toFixed(1)).join(',')).join(' '),
            fill: accent ? this._accent || '#f6a72a' : '#f4f1e8',
            'data-code': k[1],
          });
          keysG.appendChild(poly);
          if (accent) {
            this._accentKeys = this._accentKeys || [];
            this._accentKeys.push(poly);
          }

          const c = quad((u0 + u1) / 2, (rv0 + rv1) / 2);
          if (k[0] && k[0].length === 1) {
            const t = el('text', {
              x: c[0].toFixed(1), y: (c[1] + 4).toFixed(1),
              'text-anchor': 'middle', 'font-size': '10',
              'font-family': 'Helvetica Neue, Arial, sans-serif',
              fill: accent ? '#4a2f06' : '#b9b3a5', 'font-weight': '700',
            });
            t.textContent = k[0];
            keysG.appendChild(t);
          }
          this._keys.set(k[1], { el: poly, cx: c[0], cy: c[1], u: (u0 + u1) / 2, baseFill: poly.getAttribute('fill') });
        });
      });
    }

    /* ---------- 事件 ---------- */
    _cache() {
      const q = (s) => this._svg.querySelector(s);
      this._refs = {
        body: q('#body'), tail: q('#tail'), head: q('#head'),
        armL: q('#armL'), armR: q('#armR'),
        eyes: [...this._svg.querySelectorAll('.eye')],
        pupils: [...this._svg.querySelectorAll('.pupil')],
      };
    }

    _bind() {
      this._onKeyDown = (e) => {
        if (!this._active || e.metaKey || e.ctrlKey || e.altKey) return;
        if (!e.code || e.code === 'Unidentified') return;  // 移动端软键盘：交给 pressSoft
        // 按「键码」去重：同一个键可能同时由全局监听经 IPC 送来，90ms 内只算一次。
        // 必须是 per-code —— 全局时间戳会把快速连打的不同键互相吞掉。
        if (this._dedupKey(e.code)) return;
        // 通知主进程「这是真实按键」，用于状态行的「真实键距今」自证
        try { if (window.keycat && window.keycat.realKey) window.keycat.realKey(); } catch (_) {}
        this.press(e.code, e.key);
      };
      this._onKeyUp = (e) => {
        if (!e.code) return;
        this.release(e.code);
      };
      this._onPointer = (e) => {
        const r = this.host.getBoundingClientRect();
        if (!r.width) return;
        this._pointer = {
          x: clamp((e.clientX - r.left) / r.width, 0, 1),
          y: clamp((e.clientY - r.top) / r.height, 0, 1),
        };
      };
      window.addEventListener('pointermove', this._onPointer, { passive: true });
      this._onVis = () => {
        // 注意：这里以前会在 document.hidden 时 cancelAnimationFrame —— 自己把
        // 循环掐死，然后指望 visibilitychange 再把它叫醒。而失焦的透明置顶窗口
        // 常常被 Chromium 判成 hidden 却再也不发 visible，于是一停到底。
        // 现在只负责「可见时确保在跑」，掐断交给看门狗判断。
        if (!document.hidden) this._breathe();
      };
      document.addEventListener('visibilitychange', this._onVis);
      if ('IntersectionObserver' in window) {
        this._io = new IntersectionObserver((entries) => {
          this._visible = entries[0].isIntersecting;
          if (this._visible) this._breathe();
        }, { threshold: 0 });
        this._io.observe(this.host);
      }
    }

    /* 同一页面多个实例时，只有最后激活的那个收键盘 */
    setActive(on) {
      const want = !!on;
      if (want === this._active) return;
      this._active = want;
      window.removeEventListener('keydown', this._onKeyDown);
      window.removeEventListener('keyup', this._onKeyUp);
      if (!want) { this.releaseAll(); return; }
      if (activeInstance && activeInstance !== this) activeInstance.setActive(false);
      activeInstance = this;
      window.addEventListener('keydown', this._onKeyDown);
      window.addEventListener('keyup', this._onKeyUp);
    }

    /* ---------- 按下 ---------- */
    press(code, key) {
      if (!code) return;
      // 操作系统按键重复会连续发 keydown；按住期间只保留第一次按下，
      // 但重置自动释放计时器，避免长按被误判成丢 keyup。
      if (this._held[code]) {
        const held = this._held[code];
        const repeatAt = performance.now();
        clearTimeout(held.timer);
        held.at = repeatAt;
        this._lastInputAt = repeatAt;
        this._state = this._comboCount >= 8 ? 'combo' : 'typing';
        held.timer = setTimeout(() => this.release(code), 1500);
        return;
      }
      if (!this._keys.has(code) && !/^Key[A-Z]$|^Digit\d$/.test(code)) {
        // 不认识的键也给反馈，但位置就近处理
      }
      const k = this._keys.get(code);
      const now = performance.now();
      if (now - (this._lastInputAt || 0) < 1200) this._comboCount += 1;
      else this._comboCount = 1;
      this._lastInputAt = now;
      this._state = this._comboCount >= 8 ? 'combo' : 'typing';
      if (code === 'Backspace' || code === 'Enter' || code === 'NumpadEnter') {
        this._special = code;
        this._specialUntil = now + 320;
      }
      let label = LABEL[code] || (key && key.length === 1 ? key.toUpperCase() : '');
      // 中文/表情等非 ASCII 单字：直接把字印在键帽上
      if (key && [...key].length === 1 && /[^\x00-\x7F]/.test(key)) label = key;
      this.host.dispatchEvent(new CustomEvent('keycat:press', {
        detail: { code, key }, bubbles: true, composed: true,
      }));

      // 按住期间保持键帽下沉和对应爪子落下；release 时恢复。
      this._held[code] = {
        k: k || null,
        at: now,
        timer: setTimeout(() => this.release(code), 1500),
      };
      if (k) {
        k.el.setAttribute('fill', '#ffe6a8');
        k.el.style.transform = 'translateY(2px)';
        k.el.style.transformBox = 'fill-box';
        k.el.style.transformOrigin = 'center';
      }
      this._syncHands();

      if (this._sound) {
        const heavy = /^(Space|Enter|NumpadEnter|Backspace|Tab|ShiftLeft|ShiftRight)$/.test(code);
        CLICK.click(heavy ? 1.35 : 1);
      }

      // 连打时尾巴和呼吸会加快，但完全由真实按键驱动，不做任何自发输入。
      this._energy = Math.min(1, (this._energy || 0) + 0.2);
      if (this._reduced) return;
      this._spawnCap(k ? k.cx : rnd(380, 700), k ? k.cy : rnd(1560, 1700), label);
    }

    release(code) {
      const held = this._held[code];
      if (!held) return false;
      clearTimeout(held.timer);
      delete this._held[code];
      const k = held.k;
      if (k) {
        k.el.setAttribute('fill', k.baseFill);
        k.el.style.transform = 'none';
      }
      this._syncHands();
      return true;
    }

    releaseAll() {
      for (const code of Object.keys(this._held)) this.release(code);
    }

    _syncHands() {
      const R = this._refs || {};
      let left = false, right = false;
      for (const code of Object.keys(this._held)) {
        const k = this._held[code].k;
        if (k && k.u > 0.52) right = true;
        else left = true;
      }
      if (R.armL) R.armL.style.transform = left ? 'translateY(9px)' : 'none';
      if (R.armR) R.armR.style.transform = right ? 'translateY(9px)' : 'none';
    }

    type(text) {
      [...text].forEach((ch, i) => {
        setTimeout(() => this.press(charToCode(ch), ch), i * 110);
      });
    }

    /* per-code 90ms 去重：DOM keydown 和全局监听共用同一张时间戳表。
     * 猫窗口有焦点时同一个键会走两条路，无论谁先到都只飞一颗键帽；
     * 不同键互不影响，快速连打不丢键。now > prev 保证时钟异常时自愈。 */
    _dedupKey(code) {
      if (!this._lastKeyAt) this._lastKeyAt = Object.create(null);
      const now = Date.now();
      const prev = this._lastKeyAt[code] || 0;
      if (prev && now > prev && now - prev < 90) return true;
      this._lastKeyAt[code] = now;
      return false;
    }

    /* 全局监听 / 软键盘用 */
    pressSoft(code, ch) {
      if (this._dedupKey(code)) return;
      this.press(code, ch);
    }

    releaseSoft(code) {
      this.release(code);
    }

    /* ---------- 键帽飞出（对象池） ---------- */
    _makeCapNode() {
      const g = el('g');
      const inner = el('g', { class: 'cap' });
      inner.style.transformBox = 'fill-box';
      inner.style.transformOrigin = 'center';
      const { w, h, r } = CAP;
      inner.appendChild(el('rect', {
        x: -w / 2, y: -h / 2, width: w, height: h, rx: r,
        fill: '#fffdf7', stroke: '#17130e', 'stroke-width': 4.5,
      }));
      const text = el('text', {
        x: 0, y: 10, 'text-anchor': 'middle',
        'font-family': 'Helvetica Neue, Arial, sans-serif',
        'font-size': '27', 'font-weight': '700', fill: '#26221c',
      });
      text.style.display = 'none';
      inner.appendChild(text);
      g.appendChild(inner);
      g._inner = inner;
      g._text = text;
      return g;
    }

    _acquireCap() {
      return this._capPool.pop() || this._makeCapNode();
    }

    _recycleCap(g) {
      if (!g) return;
      clearTimeout(g._dropTimer);
      g._dropTimer = 0;
      g._token = (g._token || 0) + 1;
      if (g._inner) {
        g._inner.onanimationend = null;
        g._inner.classList.remove('fly');
        g._inner.style.animation = 'none';
      }
      if (g.parentNode) g.remove();
      const i = this._live.indexOf(g);
      if (i > -1) this._live.splice(i, 1);
      if (this._capPool.length < 24) this._capPool.push(g);
    }

    _spawnCap(x, y, label) {
      const g = this._acquireCap();
      const inner = g._inner;
      const text = g._text;
      g.setAttribute('transform', 'translate(' + x.toFixed(1) + ',' + y.toFixed(1) + ')');
      text.textContent = label || '';
      text.style.display = label ? '' : 'none';
      inner.classList.remove('fly');
      inner.style.animation = 'none';
      void inner.getBoundingClientRect(); // 复用节点时强制动画从头开始

      this._caps.appendChild(g);
      this._live.push(g);
      while (this._live.length > 14) this._recycleCap(this._live[0]);

      const dx = rnd(46, 142) * (Math.random() > 0.16 ? 1 : -1);
      const rise = rnd(46, 104);
      const rot = rnd(-13, 13);
      const dur = Math.round(rnd(1400, 1900));
      const px = (f) => (dx * f).toFixed(1) + 'px';
      const py = (f) => (-rise * f).toFixed(1) + 'px';
      const dg = (f) => (rot * f).toFixed(1) + 'deg';
      const st = inner.style;
      st.setProperty('--x1', px(0.1)); st.setProperty('--y1', py(0.3)); st.setProperty('--r1', dg(0.45));
      st.setProperty('--x2', px(0.32)); st.setProperty('--y2', py(0.52)); st.setProperty('--r2', dg(0.7));
      st.setProperty('--x3', px(0.68)); st.setProperty('--y3', py(0.8)); st.setProperty('--r3', dg(0.92));
      st.setProperty('--x4', px(1)); st.setProperty('--y4', py(1)); st.setProperty('--r4', dg(1));
      st.setProperty('--dur', dur + 'ms');
      inner.style.animation = '';
      inner.classList.add('fly');

      const token = (g._token || 0) + 1;
      g._token = token;
      const drop = () => {
        if (g._token !== token) return;
        this._recycleCap(g);
      };
      inner.onanimationend = drop;
      g._dropTimer = setTimeout(drop, dur + 150);
    }

    /* ---------- 眨眼 / 呼吸 / 眼神 ---------- */
    _blinkLoop() {
      const blink = () => {
        const eyes = (this._refs && this._refs.eyes) || [];
        eyes.forEach((e) => { e.style.transform = 'scaleY(.08)'; });
        setTimeout(() => eyes.forEach((e) => { e.style.transform = 'none'; }), 120);
        this._blinkTimer = setTimeout(blink, rnd(2600, 6200));
      };
      this._blinkTimer = setTimeout(blink, rnd(1200, 3000));
    }

    _breathe() {
      cancelAnimationFrame(this._raf);
      if (!this._t0) this._t0 = performance.now();
      this._raf = requestAnimationFrame(this._rafTick);
    }

    _tick(now) {
      // 先续上 rAF，后面提前 return 也不会把循环断掉
      this._raf = requestAnimationFrame(this._rafTick);
      // 限帧 30fps。软件合成（--disable-gpu）下 rAF 实测能跑到 160fps，
      // 白白烧 CPU，还会拖慢整机 —— 而低级键盘钩子对主线程延迟很敏感。
      if (now - this._lastDraw < 33) return;
      this._lastDraw = now;

      const R = this._refs || {};
      const t = (now - this._t0) / 1000;
      const dt = this._lastTickAt ? Math.min(0.12, (now - this._lastTickAt) / 1000) : 0;
      this._lastTickAt = now;

      const idle = now - (this._lastInputAt || 0);
      if (idle > 45000) this._state = 'rest';
      else if (idle > 1500 && this._state !== 'idle') this._state = 'idle';

      const energy = Math.max(0, Math.min(1, (this._energy || 0) - dt * 0.55));
      this._energy = energy;
      const resting = this._state === 'rest';

      if (R.body) {
        const speed = resting ? 0.55 : 1.1 + energy * 0.9;
        const breath = resting ? 0.003 : 0.006 + energy * 0.004;
        R.body.style.transform = 'scaleY(' + (1 + Math.sin(t * speed) * breath).toFixed(4) + ')';
      }
      if (R.tail) {
        const speed = resting ? 0.45 : 0.9 + energy * 1.8;
        const amp = resting ? 1.4 : 3.2 + energy * 5.5;
        R.tail.style.transform = 'rotate(' + (Math.sin(t * speed) * amp).toFixed(2) + 'deg)';
      }

      let head = 'none';
      if (this._specialUntil > now) {
        head = this._special === 'Backspace'
          ? 'translateY(3px) rotate(-2.5deg)'
          : 'translateY(4px) scale(1.02)';
      } else if (this._state === 'combo') {
        head = 'translateY(' + (Math.sin(t * 7) * 1.2).toFixed(1) + 'px)';
      } else if (resting) {
        head = 'translateY(1px)';
      }
      if (R.head) R.head.style.transform = head;

      const px = (this._pointer.x - 0.5) * 18;
      const py = (this._pointer.y - 0.5) * 12;
      if (R.pupils) {
        R.pupils.forEach((p) => {
          p.style.transform = 'translate(' + px.toFixed(1) + 'px,' + py.toFixed(1) + 'px)';
          p.style.transformBox = 'fill-box';
        });
      }
      this._frames++;
      this._lastFrame = now;
    }

    /* 单一兜底调度器：rAF 正常时只做轻量检查；rAF 被 Chromium 挂起时
     * 由这一个 33ms 定时器补帧。不再同时开 250ms 检查 + 33ms 快档两套定时器。 */
    _watchdog() {
      clearInterval(this._wd);
      this._wd = setInterval(() => {
        const now = performance.now();
        if (now - (this._rafOk || 0) < 400) return;
        this._tick(now);
        this._breathe();
      }, 33);
    }

    frameCount() { return this._frames; }
    getState() { return { state: this._state, combo: this._comboCount, energy: Math.round(this._energy * 100) / 100 }; }

    /* ---------- 自动演示 ---------- */
    startAutoplay() {
      const words = ['hello', 'vibe', 'coding', 'meow', 'cat', 'type', 'nice', 'key'];
      const step = () => {
        if (!this.host.isConnected) return;
        const w = words[(Math.random() * words.length) | 0];
        let i = 0;
        const tick = () => {
          if (!this.host.isConnected) return;
          if (i < w.length) {
            const ch = w[i++];
            this.press(charToCode(ch), ch);
            this._autoTimer = setTimeout(tick, rnd(85, 190));
          } else {
            this._autoTimer = setTimeout(step, rnd(700, 1500));
          }
        };
        tick();
      };
      this._autoTimer = setTimeout(step, 600);
    }

    stopAutoplay() { clearTimeout(this._autoTimer); }
  }

  function charToCode(ch) {
    if (/[a-zA-Z]/.test(ch)) return 'Key' + ch.toUpperCase();
    if (/\d/.test(ch)) return 'Digit' + ch;
    if (ch === ' ') return 'Space';
    return 'Key' + (ch.toUpperCase().charCodeAt(0) || 65);
  }

  /* ---------------- 自定义元素外壳 ---------------- */
  class KeycatTyping extends HTMLElement {
    static get observedAttributes() { return ['autoplay', 'accent', 'transparent', 'sound']; }

    constructor() {
      super();
      this._s = new KeycatScene(this, { variant: this.getAttribute('variant') || 'black' });
    }

    connectedCallback() { this._s.start(); }
    disconnectedCallback() { this._s.destroy(); }

    attributeChangedCallback(name, oldV, newV) {
      if (!this._s) return;
      if (name === 'accent' && newV) this._s.setAccent(newV);
      else if (name === 'transparent') this._s._applyViewBox();
      else if (name === 'sound') this._s.setSound(newV !== null);
      else if (name === 'autoplay') {
        if (newV === null) this._s.stopAutoplay();
        else if (this.isConnected) this._s.startAutoplay();
      }
    }

    press(code, key) { return this._s.press(code, key); }
    pressSoft(code, ch) { return this._s.pressSoft(code, ch); }
    release(code) { return this._s.release(code); }
    releaseAll() { return this._s.releaseAll(); }
    type(text) { return this._s.type(text); }
    setActive(on) { return this._s.setActive(on); }
    setSound(on) { return this._s.setSound(on); }
    isSoundOn() { return this._s.isSoundOn(); }
    setVolume(v) { return this._s.setVolume(v); }
    setPointer(nx, ny) { return this._s.setPointer(nx, ny); }
    frameCount() { return this._s.frameCount(); }
    getState() { return this._s.getState(); }
    startAutoplay() { return this._s.startAutoplay(); }
    stopAutoplay() { return this._s.stopAutoplay(); }
  }

  // 先暴露 Scene：即使下面自定义元素注册失败，扩展里也能用
  window.Keycat = Object.assign(window.Keycat || {}, { Scene: KeycatScene });
  window.KeycatTyping = KeycatTyping;
  try {
    if (!customElements.get('keycat-typing')) customElements.define('keycat-typing', KeycatTyping);
  } catch (e) {
    console.warn('[keycat] 自定义元素注册失败（不影响 Keycat.Scene）:', e && e.message);
  }
})();
