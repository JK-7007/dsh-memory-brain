/**
 * 记忆图谱 —— 客户端渲染层。
 *
 * 世界观：恒星是人格（人设、性格、主人的喜好），行星是一条条记忆。
 *   · 越常被调用 → 轨道越靠内（离恒星越近）
 *   · 普通记录按创建或手动复习时间降级：原文 → 摘要 → 关键词 → 档案残影
 *   · 自动触及只改变热度；灰烬是手动遗忘，和到期归档分别处理。
 *
 * 这个文件是手写的 __ModuleLoader__ bundle，不需要构建工具。
 */
window.__ModuleLoader__.load({
  id: 'dsh-memory-brain',
  factory: function (require) {
    var ReactModule = require('react')
    // 有的宿主给的是 ESM 命名空间（hooks 挂在 default 上），两种形状都兼容
    var React = ReactModule && typeof ReactModule.useState === 'function'
      ? ReactModule
      : (ReactModule && ReactModule.default ? ReactModule.default : ReactModule)
    var h = React.createElement
    var useState = React.useState
    var useEffect = React.useEffect
    // 情绪页的进入态要在浏览器第一次绘制之前挂上，用 useEffect 会闪一帧
    var useLayoutEffect = React.useLayoutEffect || React.useEffect
    var useRef = React.useRef
    var useCallback = React.useCallback
    var useMemo = React.useMemo

    var API = '/api/orbit'
    var PANEL_ID = 'memory-brain'
    var TAU = Math.PI * 2
    var DISPLAY_NAME = '记忆图谱'
    var BUILD = 'atlas-019-r3-3.18'

    /** 四档心境各自的颜色（来自鱼的心：平静/委屈/害怕/回避） */
    var HEART_COLORS = { calm: '#ffd479', wronged: '#ff9f7a', afraid: '#9fb4e0', shut: '#8b93b8' }
    /** 九维驱动的顺序与颜色，围着恒星画一圈刻度 */
    var DRIVE_ORDER = [
      ['attachment', '依恋', '#ff9fc4'],
      ['intimacy', '亲密', '#ffb08a'],
      ['joy', '喜悦', '#ffd479'],
      ['curiosity', '好奇', '#8fe6d4'],
      ['social', '社交', '#7bf0d0'],
      ['duty', '责任', '#9fb4e0'],
      ['reflection', '思考', '#b6a8ff'],
      ['stress', '压力', '#ff8f8f'],
      ['fatigue', '疲惫', '#8b93b8'],
    ]

    /** 九维雷达的轴序：顺时针，顶上是依恋（和参考图一致） */
    var RADAR_AXES = [
      ['attachment', '依恋', '想念熟悉的人、希望保持联系的程度。'],
      ['curiosity', '好奇', '对新话题和新体验的兴趣。'],
      ['reflection', '思考', '回顾、梳理和琢磨事情的倾向。'],
      ['duty', '责任', '对承诺和待办事项的关注。'],
      ['social', '社交', '主动交流及参与对话的意愿。'],
      ['fatigue', '疲惫', '需要休息与恢复的程度。'],
      ['intimacy', '亲密', '愿意分享感受、拉近距离的程度。'],
      ['stress', '压力', '感到紧张或被事情牵扯的程度。'],
      ['joy', '喜悦', '对愉快和满足感的记录。'],
    ]

    /**
     * 每一维「高了 / 低了」分别会让她的语气怎么变——就是 heart.js 里
     * DIM_ACT / LOW_ACT 那两张表，只是这里写成人话给人看。
     * 平常不占地方，点开某一维才展开（和 qq-bridge/src/heart.js 的阈值保持一致）。
     */
    var DRIVE_NOTE = {
      attachment: { highAt: 65, high: '会主动搭一句，不用等他先开口。', low: null, lowAt: 0 },
      curiosity: { highAt: 65, high: '想问就问，不装懂。', lowAt: 30, low: '不硬找话题，他聊什么就接什么。' },
      reflection: { highAt: 65, high: '先想清楚再说，不抢话。', low: null, lowAt: 0 },
      duty: { highAt: 65, high: '该提醒的就提醒，不替他兜着。', low: null, lowAt: 0 },
      social: { highAt: 55, high: '话可以多一点，不急着收。', lowAt: 30, low: '自己找点事做，不干等。' },
      fatigue: { highAt: 55, high: '能一句说完就不说两句。', low: null, lowAt: 0 },
      intimacy: { highAt: 70, high: '可以松一点，不端着。', low: null, lowAt: 0 },
      stress: { highAt: 55, high: '不把弦绷着，能往后推的先推一下。', low: null, lowAt: 0 },
      joy: { highAt: 70, high: '敢开玩笑、敢接梗，不端着。', lowAt: 35, low: '话短一点，不用硬撑热闹。' },
    }

    /**
     * 旧管理工具 MoodSheet 的九维说明：只写公开 heart.js 已接通的即时联动
     * 与桌面实际文本事件，不把未接通的 moodLine 定义当作桌面提示词。
     * 页面读数口径由 MoodSheet 明示为当天可用记录中最新一条，并非日均。
     * 联动发生在心跳结算时，判断和计算都看尚未取整的值。
     */
    var MOOD_FIELD_NOTE = {
      attachment: {
        link: '依恋高于 70 且高于亲密时，会抬高亲密；亲密高于 75 且高于依恋时，会回拉依恋。社交低于 30 或责怪达到 55 时，依恋会被压低。',
        desktop: '夸奖、道歉会让依恋略升，强烈责怪会拉低它。',
      },
      curiosity: {
        link: '好奇高于 75 时，会让喜悦跟着上升；疲惫高于 60 时，好奇会被压低。',
        desktop: '普通消息会让好奇略升，连续发消息时增量会递减。',
      },
      reflection: {
        link: '思考不参与即时联动，不会直接带动其他维度。',
        desktop: '责怪会让思考上升，道歉会让它回落。',
      },
      duty: {
        link: '责任不参与即时联动，不会直接带动其他维度。',
        desktop: '桌面文本分类没有会提升责任的类别，它随心跳逐渐回到基准值。',
      },
      social: {
        link: '社交低于 30 时，依恋会跟着下降。',
        desktop: '普通消息会让社交上升，休息恢复会把它降下来。',
      },
      fatigue: {
        link: '疲惫高于 60 时，会压低好奇。',
        desktop: '普通消息会让疲惫略升，但越疲惫新增越少；休息恢复会把它降下来。',
      },
      intimacy: {
        link: '亲密高于 75 且高于依恋时，会抬高依恋；依恋高于 70 且高于亲密时，会回拉亲密。责怪达到 55 后，每拍都会磨损一点亲密。',
        desktop: '夸奖会让亲密上升，普通消息也会让它略升。',
      },
      stress: {
        link: '压力高于 60 时，会压低喜悦；喜悦高于 75 时，又会缓解压力。',
        desktop: '责怪会让压力上升，夸奖和道歉会让它回落。',
      },
      joy: {
        link: '喜悦高于 75 时，会缓解压力；压力高于 60 会压低喜悦，好奇高于 75 又会抬升喜悦。',
        desktop: '夸奖、道歉和普通消息会让喜悦上升，责怪会让它回落。',
      },
    }

    /** 诊断仅留在客户端控制台，不向宿主落盘上传。 */
    function report(stage, extra) {
      // 测试缝：dom-smoke / smoke-orbit 靠它接住被 attempt() 吞掉的绘制异常。
      // 不设就完全不执行，不影响线上行为。
      if (globalThis.__memoryAtlasReport) globalThis.__memoryAtlasReport(stage, extra)
      if (stage === 'error' || stage === 'rejection') console.debug('[memory-atlas]', stage, extra)
    }

    function boxOf(el) {
      if (!el) return null
      var rect = el.getBoundingClientRect()
      return {
        tag: el.tagName,
        cls: String(el.className || '').slice(0, 40),
        x: Math.round(rect.left), y: Math.round(rect.top),
        w: Math.round(rect.width), h: Math.round(rect.height),
        display: typeof getComputedStyle === 'function' ? getComputedStyle(el).display : '',
        position: typeof getComputedStyle === 'function' ? getComputedStyle(el).position : '',
      }
    }

    /** 读左栏宽度（app 用 CSS 变量控制），读不到就退回一个保守值 */
    function sidebarWidth() {
      var raw = ''
      try {
        var style = getComputedStyle(document.documentElement)
        raw = style.getPropertyValue('--dsh-sidebar-width') || style.getPropertyValue('--dsh-windows-sidebar-width') || ''
      } catch (error) { raw = '' }
      var value = parseInt(raw, 10)
      return Number.isFinite(value) && value > 40 ? value : 268
    }

    // ---------- 小工具 ----------
    function clamp(v, a, b) { return v < a ? a : v > b ? b : v }

    // ---------- 钴蓝笔触 ----------
    // 过渡期临时铺一张 canvas 描线，画完就拆；真正的字、点和图表永远是原生 DOM。
    var PEN_TAU = Math.PI * 2
    var PEN_SVG = 'http://www.w3.org/2000/svg'
    function penEase(x) { x = clamp(x, 0, 1); return x * x * (3 - 2 * x) }
    // 中段接近匀速、收笔略缓；按长度推进而不是按点数量，长短线看起来才一样快
    function penProgress(x) { return .72 * x + .28 * x * x * (3 - 2 * x) }
    function penSample(d, project) {
      var path = document.createElementNS(PEN_SVG, 'path')
      path.setAttribute('d', d)
      var length = path.getTotalLength()
      var steps = Math.min(168, Math.max(16, Math.ceil(length / 6)))
      var points = []
      for (var i = 0; i <= steps; i += 1) {
        var point = path.getPointAtLength(length * i / steps)
        points.push(project(point.x, point.y))
      }
      return points
    }
    function penArcs(x, y, r, start, count) {
      var part = PEN_TAU / count, steps = Math.max(16, Math.ceil(84 / count)), arcs = []
      for (var i = 0; i < count; i += 1) {
        var arc = []
        for (var j = 0; j <= steps; j += 1) {
          var a = start + part * (i + j / steps)
          arc.push([x + Math.cos(a) * r, y + Math.sin(a) * r])
        }
        arcs.push(arc)
      }
      return arcs
    }
    function penSplit(points, count, shift) {
      var p = points
      if (shift && points.length > 2) {
        var joined = points[0], tail = points[points.length - 1]
        var loop = Math.hypot(joined[0] - tail[0], joined[1] - tail[1]) < .01 ? points.slice(0, -1) : points
        var k = ((shift % loop.length) + loop.length) % loop.length
        p = loop.slice(k).concat(loop.slice(0, k + 1))
      }
      var parts = []
      for (var i = 0; i < count; i += 1) {
        parts.push(p.slice(Math.round(i * (p.length - 1) / count), Math.round((i + 1) * (p.length - 1) / count) + 1))
      }
      return parts
    }
    // 屏幕外的段落先裁掉再排时间，否则开头会留一段什么都不发生
    function penVisible(points, w, h) {
      var pieces = [], piece
      for (var i = 1; i < points.length; i += 1) {
        var x = points[i - 1][0], y = points[i - 1][1]
        var u = points[i][0], v = points[i][1]
        var dx = u - x, dy = v - y
        var lo = 0, hi = 1
        var bounds = [[-dx, x + 2], [dx, w + 2 - x], [-dy, y + 2], [dy, h + 2 - y]]
        for (var b = 0; b < bounds.length; b += 1) {
          var p0 = bounds[b][0], q = bounds[b][1]
          if (!p0) { if (q < 0) { hi = -1; break } continue }
          if (p0 < 0) lo = Math.max(lo, q / p0); else hi = Math.min(hi, q / p0)
        }
        if (hi <= lo) { piece = null; continue }
        if (!piece || lo > 0) { piece = [[x + dx * lo, y + dy * lo]]; pieces.push(piece) }
        piece.push([x + dx * hi, y + dy * hi])
        if (hi < 1) piece = null
      }
      return pieces
    }
    var penGlowSprite = null
    function penGlow() {
      if (penGlowSprite) return penGlowSprite
      var sprite = document.createElement('canvas')
      sprite.width = 40; sprite.height = 40
      var ctx = sprite.getContext('2d')
      if (!ctx) return null
      var gradient = ctx.createRadialGradient(20, 20, 0, 20, 20, 20)
      gradient.addColorStop(0, 'rgba(245,250,255,1)')
      gradient.addColorStop(.14, 'rgba(211,230,255,.98)')
      gradient.addColorStop(.26, 'rgba(84,152,254,.78)')
      gradient.addColorStop(.52, 'rgba(55,105,238,.30)')
      gradient.addColorStop(1, 'rgba(55,105,238,0)')
      ctx.fillStyle = gradient
      ctx.fillRect(0, 0, 40, 40)
      penGlowSprite = sprite
      return sprite
    }
    /** 一支笔：若干条线 + 若干块剪影，按时间参数同时推进，笔尖带光 */
    function createPen(host, w, h, kind) {
      var canvas = document.createElement('canvas')
      var dpr = Math.min(1.5, window.devicePixelRatio || 1)
      canvas.className = 'ink-pen ink-pen-' + kind
      canvas.setAttribute('aria-hidden', 'true')
      canvas.width = Math.max(1, Math.round(w * dpr))
      canvas.height = Math.max(1, Math.round(h * dpr))
      var ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('ink canvas unavailable')
      ctx.setTransform(canvas.width / w, 0, 0, canvas.height / h, 0, 0)
      ctx.lineJoin = 'round'
      ctx.lineCap = 'round'
      var blue = ''
      try { blue = String(getComputedStyle(host).getPropertyValue('--blue') || '').trim() } catch (error) { blue = '' }
      ctx.strokeStyle = blue || '#284cab'
      var strokes = [], silhouettes = [], prior = null, until = 0
      var sprite = penGlow()
      function silhouette(points, options) {
        var opt = options || {}
        var start = opt.start === undefined ? .3 : opt.start
        var end = opt.end === undefined ? .63 : opt.end
        var alpha = opt.alpha === undefined ? .13 : opt.alpha
        if (!points || points.length < 3) return
        var path = new Path2D()
        path.moveTo(points[0][0], points[0][1])
        for (var i = 1; i < points.length; i += 1) path.lineTo(points[i][0], points[i][1])
        path.closePath()
        silhouettes.push({ path: path, start: start, end: end, alpha: alpha })
        until = Math.max(until, end)
      }
      function add(points, options) {
        var opt = options || {}
        var start = opt.start === undefined ? 0 : opt.start
        var end = opt.end === undefined ? .8 : opt.end
        var alpha = opt.alpha === undefined ? .72 : opt.alpha
        var width = opt.width === undefined ? 1.25 : opt.width
        var tip = opt.tip || 0
        var pieces = penVisible(points || [], w, h)
        for (var i = 0; i < pieces.length; i += 1) {
          var p = pieces[i]
          var lengths = [0]
          var full = new Path2D()
          full.moveTo(p[0][0], p[0][1])
          for (var j = 1; j < p.length; j += 1) {
            lengths.push(lengths[j - 1] + Math.hypot(p[j][0] - p[j - 1][0], p[j][1] - p[j - 1][1]))
            full.lineTo(p[j][0], p[j][1])
          }
          var total = lengths[lengths.length - 1]
          if (total <= 1) continue
          strokes.push({ p: p, lengths: lengths, total: total, full: full, start: start, end: end, alpha: alpha, width: width, tip: tip })
          until = Math.max(until, end)
        }
      }
      function paint(time, opacity) {
        var alphaOut = opacity === undefined ? 1 : opacity
        if (prior && prior.time >= until && time >= until && prior.alpha === alphaOut) return
        prior = { time: time, alpha: alphaOut }
        ctx.clearRect(0, 0, w, h)
        ctx.fillStyle = ctx.strokeStyle
        for (var s = 0; s < silhouettes.length; s += 1) {
          var shape = silhouettes[s]
          if (time <= shape.start) continue
          var k = clamp((time - shape.start) / Math.max(.001, shape.end - shape.start), 0, 1)
          ctx.globalAlpha = shape.alpha * alphaOut * k * k * (3 - 2 * k)
          ctx.fill(shape.path)
        }
        var heads = []
        for (var i = 0; i < strokes.length; i += 1) {
          var track = strokes[i]
          if (time < track.start) continue
          var u = clamp((time - track.start) / Math.max(.001, track.end - track.start), 0, 1)
          var distance = track.total * penProgress(u)
          ctx.globalAlpha = track.alpha * alphaOut
          ctx.lineWidth = track.width
          if (u === 1) {
            ctx.stroke(track.full)
          } else if (distance > .2) {
            var a = 0, b = track.p.length - 1
            while (a + 1 < b) { var mid = (a + b) >> 1; if (track.lengths[mid] <= distance) a = mid; else b = mid }
            var ratio = (distance - track.lengths[a]) / Math.max(.001, track.lengths[b] - track.lengths[a])
            var headX = track.p[a][0] + (track.p[b][0] - track.p[a][0]) * ratio
            var headY = track.p[a][1] + (track.p[b][1] - track.p[a][1]) * ratio
            ctx.beginPath(); ctx.moveTo(track.p[0][0], track.p[0][1])
            for (var n = 1; n <= a; n += 1) ctx.lineTo(track.p[n][0], track.p[n][1])
            ctx.lineTo(headX, headY)
            ctx.stroke()
            if (track.tip) heads.push([headX, headY, track.tip, Math.min(1, .34 + u * 15, (1 - u) * 9)])
          } else if (track.tip) {
            heads.push([track.p[0][0], track.p[0][1], track.tip, .34])
          }
        }
        heads.sort(function (a, b) { return b[2] - a[2] })
        var count = Math.min(heads.length, 10)
        for (var m = 0; m < count; m += 1) {
          var head = heads[m]
          if (sprite) {
            ctx.globalAlpha = head[3] * alphaOut
            ctx.drawImage(sprite, head[0] - head[2], head[1] - head[2], head[2] * 2, head[2] * 2)
          }
          ctx.globalAlpha = head[3] * alphaOut
          ctx.fillStyle = '#edf7ff'
          ctx.beginPath(); ctx.arc(head[0], head[1], head[2] * .12, 0, PEN_TAU); ctx.fill()
        }
        ctx.globalAlpha = 1
      }
      host.appendChild(canvas)
      return { canvas: canvas, add: add, silhouette: silhouette, paint: paint }
    }

    /** 整圈轨道刚好落在画布里的缩放：宽屏留出标题与读数，窄屏留出上下栏 */
    function orbitFit(width, height, rOut) {
      var compact = width <= 960
      var side = compact ? Math.min(18, width * .08) : 258
      var vertical = compact ? 90 : 24
      // 再兜一层硬上限：整圈（含外圈刻度的落点）绝不越过画布边缘，
      // 全屏/窄高/宽扁三种画布都按同一个口径算
      var radius = Math.max(1, Math.min(width / 2 - side, height / 2 - vertical, Math.min(width, height) / 2 - 8) - 9)
      return radius / Math.max(.01, Number(rOut) || 4.2)
    }

    // 四条地形主曲线（与 drawField 共用同一份，避免描线与正片各画一条）
    var TERRAIN_CURVES = [
      { d: 'M-65 501 C112 370 206 394 369 244 S613 28 820 116 S1014 183 1090 86', alpha: .20, width: .9 },
      { d: 'M-70 516 C112 385 216 393 374 247 S612 28 822 117 S1016 189 1092 98', alpha: .10, width: .7 },
      { d: 'M-65 430 C136 488 324 562 445 456 S631 220 761 206 Q861 193 1058 363', alpha: .32, width: 2 },
      { d: 'M-65 437 C128 481 330 568 453 459 S642 218 761 209 Q876 198 1068 364', alpha: .12, width: 1 },
    ]

    // 岛屿等高线：与 drawField 里那份（contourPts）逐位相同，只是提到工厂作用域，
    // 好让描线也用同一条轮廓。改这里必须同步改 drawField，否则勾出来的边和正片对不上。
    function fieldContour(cx, cy, rx, ry, rough, phase) {
      var pts = []
      for (var j = 0; j <= 90; j += 1) {
        var a = j * Math.PI / 45
        var r = 1 + rough * (.52 * Math.sin(a * 3 + phase) + .24 * Math.cos(a * 7 - phase) + .13 * Math.sin(a * 13 + phase))
        var dx = rx * r * Math.cos(a), dy = ry * r * Math.sin(a)
        pts.push([cx + dx + dy * .36, cy + dy - dx * .25])
      }
      pts.push(pts[0].slice())
      return pts
    }

    /**
     * 切换动效控制器：钴蓝多笔先勾勒轮廓/剪影/刻度，正片数据就绪后同一条曲线
     * 把真画面带出来。它只碰临时 canvas 与几个 CSS 变量，不接管任何请求、
     * 不判断按钮文案；要不要播由调用方（真实的 state 变化）说了算。
     */
    function createInkMotion(options) {
      var atlasOf = options.atlas
      var keyOf = options.key
      var orbitScaleOf = options.orbitScale
      var busyOf = options.busy || function () { return false }
      var active = null
      var lastPaint = null
      var lastMapPaint = null

      function reduced() {
        try { return !!window.matchMedia('(prefers-reduced-motion: reduce)').matches } catch (error) { return false }
      }

      function dropInk(ink) {
        if (ink && ink.canvas && ink.canvas.parentNode) ink.canvas.parentNode.removeChild(ink.canvas)
      }

      function clean(run) {
        if (active !== run) return
        active = null
        if (run.frame) cancelAnimationFrame(run.frame)
        if (run.timer) clearTimeout(run.timer)
        dropInk(run.ink)
        // 情绪页的笔层挂在 drawing 上，别只拆 run.ink，不然停在情绪页会一直留一层临时画布
        dropInk(run.drawing && run.drawing.ink)
        var atlas = run.atlas
        if (atlas) {
          atlas.classList.remove('ink-pending', 'ink-mood', 'ink-wait')
          run.plate && run.plate.style.removeProperty('--ink-alpha')
          run.sheet && run.sheet.style.removeProperty('--ink-figure')
          run.sheet && run.sheet.style.removeProperty('--ink-table')
          run.sheet && run.sheet.style.removeProperty('--ink-history')
        }
        if (run.canvas) {
          run.canvas.style.removeProperty('opacity')
          if (run.tab === null) run.canvas.removeAttribute('tabindex')
          else run.canvas.setAttribute('tabindex', run.tab)
        }
      }

      function cancel() { if (active) clean(active) }

      // 数据还没到时的中性骨架：岛位、岛形是画布固定几何（FIELD_ORIGINS），
      // 不含任何记录数或内容，所以先勾这几笔不算编造假数据。
      function neutralLayout() {
        var islands = []
        for (var i = 0; i < FIELD_ORIGINS.length; i += 1) {
          var o = FIELD_ORIGINS[i]
          islands.push({ i: i, x: o[0], y: o[1], rx: o[2], ry: o[3], name: FIELD_NAMES[i], count: 0, dots: [] })
        }
        return { islands: islands, dots: [], byId: new Map() }
      }

      function traceLandscape(ink, w, h, view, scene, scope, readOnly) {
        var t = fieldTransform(w, h, view)
        var project = function (x, y) { return [t.x + x * t.s, t.y + y * t.s] }
        var picks = [TERRAIN_CURVES[0], TERRAIN_CURVES[2]]
        for (var idx = 0; idx < picks.length; idx += 1) {
          var points = penSample(picks[idx].d, project)
          var parts = penSplit(points, 2)
          for (var k = 0; k < parts.length; k += 1) {
            ink.add(idx === 0 ? parts[k].reverse() : parts[k], {
              start: idx * .035 + k * .024,
              end: .64 + idx * .042 + k * .04,
              alpha: idx === 0 ? .36 : .55,
              width: idx === 0 ? 1.05 : 1.45,
              tip: idx === 0 ? 8 : 10.2,
            })
          }
        }
        var layout = scene ? fieldLayout(scene, readOnly) : neutralLayout()
        var stagger = [.07, .086, .016, .096, .131, .116, .062]
        var shifts = [50, 70, 45, 64, 57, 48, 75]
        for (var i = 0; i < layout.islands.length; i += 1) {
          var isl = layout.islands[i]
          if (!fieldHubAvailable(isl, scope)) continue
          var step = stagger[isl.i] || .07
          var outer = fieldContour(isl.x, isl.y, isl.rx * 1.12, isl.ry * .86, .38, isl.i * 3).slice(0, -1)
          var screen = outer.map(function (pair) { return project(pair[0], pair[1]) })
          var finish = .56 + step
          ink.silhouette(screen, { start: finish - .12, end: finish + .035, alpha: isl.count ? .125 : .068 })
          var halves = penSplit(screen, 2, shifts[isl.i] || 48)
          for (var kk = 0; kk < halves.length; kk += 1) {
            ink.add(halves[kk], {
              start: step + kk * .04,
              end: finish + kk * .045,
              alpha: isl.count ? .63 : .37,
              width: isl.count ? 1.35 : .95,
              tip: kk === 0 ? 10.4 : 8.8,
            })
          }
        }
      }

      function traceOrbit(ink, w, h, scene, paint) {
        var params = (scene && scene.params) || {}
        var rOut = params.rOut || 4.2
        var rSafe = params.rSafe || 1.55
        var rCore = params.rCore || .4
        var zoom = (paint && paint.zoom) || orbitFit(w, h, rOut) * orbitScaleOf()
        var r = mapRadius(rOut, rOut) * zoom
        var s = mapRadius(rSafe, rOut) * zoom
        var x = paint ? paint.cx : w / 2
        var y = paint ? paint.cy : h / 2
        var l = lakeRadius(rCore, rOut, zoom)
        var rings = [
          [r, 4, -PEN_TAU * .365, 0, .66, .92, 1.7, 10.5],
          [s, 3, -PEN_TAU * .26, .07, .72, .71, 1.26, 8.7],
          [(s + r) / 2, 3, -PEN_TAU * .32, .12, .78, .36, 1, 0],
          [l, 2, -PEN_TAU * .20, .10, .67, .80, 1.3, 7.5],
        ]
        for (var i = 0; i < rings.length; i += 1) {
          var ring = rings[i]
          var arcs = penArcs(x, y, ring[0], ring[2], ring[1])
          for (var k = 0; k < arcs.length; k += 1) {
            ink.add(k % 2 ? arcs[k].reverse() : arcs[k], {
              start: ring[3] + k * .016, end: ring[4], alpha: ring[5], width: ring[6], tip: ring[7],
            })
          }
        }
        var hd = r + 8
        ink.add([[x - hd, y], [x + hd, y]], { start: .12, end: .75, alpha: .30, width: .9 })
        ink.add([[x, y + hd], [x, y - hd]], { start: .10, end: .72, alpha: .31, width: .9 })
      }

      /** 情绪表：沿真实 SVG 几何（雷达圈、轴、框线、表格行、趋势线）铺笔 */
      function traceMood(sheet) {
        var box = sheet.getBoundingClientRect()
        var w = box.width, h = box.height
        if (!w || !h) return null
        var radar = sheet.querySelector('.m-figure svg')
        var history = sheet.querySelector('.m-history')
        var trend = history ? history.querySelector('svg') : null
        if (!radar || !trend) return null
        function project(svg) {
          var m = svg.getScreenCTM()
          if (!m) return function (x, y) { return [x, y] }
          return function (x, y) { return [x * m.a + y * m.c + m.e - box.left, x * m.b + y * m.d + m.f - box.top] }
        }
        var at = project(radar), down = project(trend)
        var ink = createPen(sheet, w, h, 'mood')
        function rectOf(el) {
          var r = el.getBoundingClientRect()
          return [r.left - box.left, r.top - box.top, r.width, r.height]
        }
        function ends(el, projectFn) {
          return [projectFn(Number(el.getAttribute('x1')), Number(el.getAttribute('y1'))),
            projectFn(Number(el.getAttribute('x2')), Number(el.getAttribute('y2')))]
        }
        function polygonPoints(poly) {
          var out = []
          for (var i = 0; i < poly.points.length; i += 1) out.push(at(poly.points[i].x, poly.points[i].y))
          out.push(out[0])
          return out
        }
        try {
          var rings = radar.querySelectorAll('polygon[fill="none"]')
          var rim = rings.length ? rings[rings.length - 1] : null
          if (rim) {
            penSplit(polygonPoints(rim), 3).forEach(function (part, i) {
              ink.add(i === 1 ? part.reverse() : part, { start: .012 + i * .012, end: .65, alpha: .69, width: 1.25, tip: 9.1 })
            })
          }
          var outer = radar.querySelector('path[fill="none"]')
          if (outer) {
            penSplit(penSample(outer.getAttribute('d'), at), 3).forEach(function (part, i) {
              ink.add(i === 0 ? part.reverse() : part, { start: .095 + i * .025, end: .68, alpha: .34, width: .9 })
            })
          }
          var axes = Array.prototype.slice.call(radar.querySelectorAll('line'), 0, 9)
          axes.forEach(function (axis, i) {
            ink.add(ends(axis, at).reverse(), { start: .13 + (i % 3) * .028, end: .62, alpha: .33, width: .86 })
          })
          var figure = sheet.querySelector('.m-figure')
          var table = sheet.querySelector('.m-table-wrap')
          var boxes = [figure, table, history]
          boxes.forEach(function (el, i) {
            if (!el) return
            var r = rectOf(el)
            var line = [[r[0], r[1] + 1], [r[0] + r[2], r[1] + 1]]
            ink.add(i === 1 ? line.reverse() : line, { start: [.018, 0, .045][i], end: [.61, .63, .71][i], alpha: .75, width: 1.45, tip: 9.3 })
          })
          if (table) {
            var tableBox = rectOf(table)
            var inner = table.querySelector('.m-table')
            var innerBox = inner ? rectOf(inner) : tableBox
            var rows = Array.prototype.slice.call(table.querySelectorAll('tbody > tr')).filter(function (row) {
              var r = rectOf(row)
              return r[1] >= tableBox[1] && r[1] + 1 < tableBox[1] + tableBox[3]
            })
            rows.forEach(function (row, i) {
              var r = rectOf(row)
              var line = [[innerBox[0], r[1]], [innerBox[0] + innerBox[2], r[1]]]
              ink.add(i % 2 ? line.reverse() : line, {
                start: .15 + (i % 3) * .055, end: .57 + (i % 3) * .072,
                alpha: i % 3 === 0 ? .39 : .26, width: .85, tip: i === 2 ? 7.6 : 0,
              })
            })
          }
          var baseline = trend.querySelector('line')
          if (baseline) ink.add(ends(baseline, down), { start: .15, end: .66, alpha: .35, width: .85 })
        } catch (error) {
          if (ink.canvas.parentNode) ink.canvas.parentNode.removeChild(ink.canvas)
          throw error
        }
        return {
          ink: ink,
          w: w,
          h: h,
          data: function (time) {
            var contour = radar.querySelector('polygon[fill-opacity]')
            if (contour) {
              penSplit(polygonPoints(contour), 3, 1).forEach(function (part, i) {
                ink.add(i === 0 ? part.reverse() : part, { start: time + .01 + i * .028, end: time + .35 + i * .028, alpha: .96, width: 1.8, tip: 10.3 })
              })
            }
            var segments = trend.querySelectorAll('line[stroke-width]')
            for (var i = 0; i < segments.length; i += 1) {
              ink.add(ends(segments[i], down), {
                start: time + .03 + (i % 3) * .043, end: time + .25 + (i % 3) * .043,
                alpha: .78, width: 1.32, tip: i % 2 === 1 ? 7.6 : 0,
              })
            }
          },
        }
      }

      function step(run, now) {
        if (active !== run) return
        var atlas = run.atlas
        if (!atlas || !atlas.isConnected) { clean(run); return }
        // 播放中途用户切到「减少动态」：立刻收手，把真画面交回去
        if (reduced()) { clean(run); return }
        try {
          if (run.kind === 'mood') { stepMood(run, now); return }
          var plate = atlas.querySelector('.plate')
          var canvas = plate && plate.querySelector('.ms-canvas')
          if (!canvas) { clean(run); return }
          // 只认「同一个归属、同一张画布、这次切换之后真正画成」的那一帧。
          // scope 不同就是旧归属的画面，绝不能拿来交接，否则会串一帧别家的内容。
          var paint = lastPaint && lastPaint.canvas === canvas && lastPaint.scene &&
            lastPaint.scope === run.scope ? lastPaint : null
          var fresh = !!(paint && paint.at >= run.born)
          var elapsed0 = Math.max(0, now - (run.start === undefined ? run.born : run.start))
          var t0 = elapsed0 / run.duration
          var inkAt0 = t0 <= .56 ? t0 : .56 + .17 * (1 - Math.exp(-(t0 - .56) / .45))
          // 交接点跟确认稿一致：图谱画到 .29、轨道画到 .56 才开始交叠，
          // 早了等于没描完就跳出正片，晚了中间会空一段
          // 还没读回来的时候画布上还是上一份数据，那帧不能当成交接帧（否则会闪一下旧内容）
          var busy = !!busyOf()
          var ready = run.kind === 'orbit'
            ? !!(fresh && paint.key === keyOf() && t0 >= .56)
            : !!(fresh && !busy && (run.epoch === null || run.epoch === undefined || paint.epoch === run.epoch) && inkAt0 >= .29)
          if (!run.ink) {
            var rect = canvas.getBoundingClientRect()
            var w = rect.width, h = rect.height
            if (!w || !h) { clean(run); return }
            run.plate = plate
            run.canvas = canvas
            run.tab = canvas.getAttribute('tabindex')
            canvas.setAttribute('tabindex', '-1')
            if (document.activeElement === canvas) canvas.blur()
            run.w = w
            run.h = h
            run.start = now - (run.kind === 'orbit' ? 20 : 0)
            atlas.classList.add('ink-pending')
          }
          // 数据没到就先用固定岛位勾骨架（位置和真图一致，不编造记录）；
          // 真场景第一次可用时按同一进度换一支笔，线条不会跳位，但岛的大小和轻重会归位
          var wantScene = (paint && paint.scene) || run.scene || null
          if (!run.ink || run.tracedScene !== wantScene) {
            dropInk(run.ink)
            run.ink = createPen(plate, run.w, run.h, 'atlas')
            if (run.kind === 'orbit') traceOrbit(run.ink, run.w, run.h, wantScene, paint)
            else traceLandscape(run.ink, run.w, run.h, neutralView(paint), wantScene, run.scope, run.readOnly)
            run.tracedScene = wantScene
          }
          if (paint && paint.scene) run.scene = paint.scene
          var elapsed = Math.max(0, now - run.start)
          var t = elapsed / run.duration
          var inkAt = t <= .56 ? t : .56 + .17 * (1 - Math.exp(-(t - .56) / .45))
          // 慢读：这一轮的画面还没到手时，让原生「正在读取记忆…」浮出来（非阻塞，不清描线）
          atlas.classList.toggle('ink-wait', !paint && (run.kind === 'orbit' ? t >= .93 : elapsed >= 660))
          if (ready && run.reveal === undefined) {
            run.reveal = now
            run.inkAtReveal = inkAt
          }
          var blend = run.reveal === undefined ? 0 : clamp((now - run.reveal) / run.fade, 0, 1)
          var shown = run.kind === 'orbit' ? penEase(blend) : .55 * blend + .45 * penEase(blend)
          if (blend >= 1) { clean(run); return }
          if (run.kind === 'orbit' && t < .54) {
            var tilt = 1 - penEase(t / .54)
            run.ink.canvas.style.transform = 'perspective(' + Math.max(540, run.w) + 'px) rotateX(' + (13 * tilt) + 'deg) rotateY(' + (-6 * tilt) + 'deg) rotateZ(' + (-1.4 * tilt) + 'deg) scale(' + (1 - .028 * tilt) + ')'
          } else if (run.kind === 'orbit' && run.ink.canvas.style.transform) {
            run.ink.canvas.style.transform = ''
          }
          var drawAt = run.kind === 'orbit'
            ? Math.max(.022, t)
            : run.reveal === undefined ? inkAt : run.inkAtReveal + (1 - run.inkAtReveal) * blend
          run.ink.paint(drawAt)
          if (run.kind === 'orbit') run.ink.canvas.style.opacity = String(1 - shown)
          else run.ink.canvas.style.opacity = String(penEase(elapsed / 90) * (1 - shown))
          if (run.reveal !== undefined) plate.style.setProperty('--ink-alpha', String(shown))
          run.frame = requestAnimationFrame(function (next) { step(run, next) })
          // 情绪页进入态必须和新 sheet 同帧挂上，否则原生内容先亮一下再被拉暗
          if (run.kind === 'mood') run.atlas.classList.add('ink-mood')
        } catch (error) {
          clean(run)
          console.debug('[memory-atlas] ink', error)
        }
      }

      function stepMood(run, now) {
        if (reduced()) { clean(run); return }
        var atlas = run.atlas
        var sheet = atlas.querySelector('.m-sheet')
        if (!sheet) { clean(run); return }
        if (!run.drawing) {
          run.sheet = sheet
          run.drawing = traceMood(sheet)
          if (!run.drawing) { clean(run); return }
          run.start = now - 20
          atlas.classList.add('ink-mood')
        }
        var t = Math.max(.025, (now - run.start) / run.duration)
        var state = sheet.getAttribute('data-mood-state')
        if (state === 'error') { clean(run); return }
        if ((state === 'ready' || state === 'empty') && run.dataAt === undefined) {
          run.dataAt = t
          run.drawing.data(t)
          run.reveal = Math.max(.53, t + .15)
        }
        var fade = run.reveal === undefined ? 0 : (t - run.reveal) / .43
        if (fade >= 1) { clean(run); return }
        run.drawing.ink.paint(t)
        if (fade > 0) {
          run.drawing.ink.canvas.style.opacity = String(1 - penEase(fade))
          sheet.style.setProperty('--ink-figure', String(penEase(fade * 1.14)))
          sheet.style.setProperty('--ink-table', String(penEase((fade - .07) / .93)))
          sheet.style.setProperty('--ink-history', String(penEase((fade - .13) / .87)))
        }
        run.frame = requestAnimationFrame(function (next) { stepMood(run, next) })
      }

      function neutralView(paint) {
        if (paint && paint.key === keyOf() && paint.fieldScale) {
          return { fieldScale: paint.fieldScale, fieldX: paint.fieldX, fieldY: paint.fieldY }
        }
        return { fieldScale: 1, fieldX: 0, fieldY: 0 }
      }

      function begin(run) {
        var atlas = atlasOf()
        if (!atlas || reduced()) return false
        cancel()
        run.atlas = atlas
        active = run
        run.born = performance.now()
        // 兜底只释放动画层：图谱/轨道 5500ms、情绪 3800ms，到点把真画面交回去
        run.timer = setTimeout(function () { clean(run) }, run.kind === 'mood' ? 3800 : 5500)
        run.frame = requestAnimationFrame(function (next) { step(run, next) })
        return true
      }

      return {
        /** 记忆图谱：重进、切归属、重新读盘都从多笔描线开始，正片画好才同步淡入 */
        map: function (info) {
          return begin({
            kind: 'map', scope: info.scope, readOnly: !!info.readOnly,
            scene: info.scene || null, view: info.view || null, epoch: info.epoch,
            duration: 720, fade: 420,
          })
        },
        orbit: function (info) {
          return begin({ kind: 'orbit', scope: info.scope, scene: info.scene || null, duration: 810, fade: 320 })
        },
        mood: function () {
          return begin({ kind: 'mood', duration: 730 })
        },
        /** 原生每帧成功画完后回报；只有同一块画布、同一个 key 才认 */
        paint: function (info) {
          var previous = lastPaint
          lastPaint = info
          if (info && info.field) lastMapPaint = info
          return previous
        },
        lastMapPaint: function () { return lastMapPaint },
        cancel: cancel,
        active: function () { return active },
      }
    }

    /**
     * 档案卡 / 抽屉 / 弹窗出现时的同一支笔：先勾一圈钴蓝，再让卡片自己浮上来。
     * 只加临时画布与两个 CSS 变量，卡片的盒子、焦点、滚动、遮罩点击全归原生。
     * 每次重新出现（节点新建或被隐藏后再显示）都重描一遍。
     */
    function installPanelInk(root) {
      if (!root) return function () {}
      var PANEL_SELECTOR = '.ms-region-archive,.ms-archive-list,.ms-record,.ms-card.ms-core,.ms-modal-mask > :is(.ms-modal,.ms-core-card)'
      var states = new WeakMap()
      var runs = new Set()

      function reducedNow() {
        try { return !!window.matchMedia('(prefers-reduced-motion: reduce)').matches } catch (error) { return false }
      }

      function clean(panel) {
        var state = states.get(panel)
        if (!state || !state.ink) return
        try { state.ink.stop() } catch (error) {}
        inkClass(panel, false)
        runs.delete(state.ink)
        states.set(panel, { visible: true, ink: null })
      }

      function start(panel, rect) {
        if (reducedNow()) return
        // 已经在起笔的，别再来一趟：两趟笔同时描同一张卡，线会叠成双的、点也会多一倍
        if (panel.classList && panel.classList.contains('is-window-tracing')) return
        // 和事件检索、知识群岛用同一支笔：点线沿边勾一遍，勾到哪组哪组才浮出来。
        // 这里不再另画一套画布描线——两套笔同时画会像两个人在描同一张纸。
        var state = { visible: true, ink: null }
        states.set(panel, state)
        try {
          inkClass(panel, true)
          var run = createWindowInk(panel, {
            onDone: function () {
              inkClass(panel, false)
              if (state.ink) runs.delete(state.ink)
              state.ink = null
            },
          })
          if (run) { state.ink = run; runs.add(run) }
          else inkClass(panel, false)
        } catch (error) {
          inkClass(panel, false)
          console.debug('[memory-atlas] panel ink', error)
        }
      }

      function update() {
        var panels = root.querySelectorAll(PANEL_SELECTOR)
        for (var i = 0; i < panels.length; i += 1) {
          var panel = panels[i]
          var state = states.get(panel)
          var rect = panel.getBoundingClientRect()
          // 先把「现在到底看不看得见」算清楚：被 hidden 包住也要算不可见，
          // 否则卡片被收起再打开时会以为它还亮着，那一次就不重描了
          var visible = !panel.closest('[hidden]') && rect.width > 0 && rect.height > 0
          if (!visible) { if (state && state.visible) state.visible = false; continue }
          // 档案抽屉在「先出 loading 再出列表」时会换内容，那是同一次出现，不要重描
          if (panel.matches('.ms-archive-list') && !panel.querySelector('.ms-archive-items')) continue
          if (state && state.visible) continue
          start(panel, rect)
        }
      }

      var observer = typeof MutationObserver === 'function' ? new MutationObserver(update) : null
      if (observer) observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] })
      if (observer) update()

      // 布局一变，描线坐标就失效了：只撤描线，卡片自己的淡入继续走完
      var dropOutlines = function () {
        runs.forEach(function (run) { try { run.stop() } catch (error) {} })
        runs.clear()
      }
      window.addEventListener('resize', dropOutlines)
      return function () {
        observer.disconnect()
        window.removeEventListener('resize', dropOutlines)
        dropOutlines()
      }
    }

    function hashStr(text) {
      var hash = 2166136261
      var str = String(text == null ? '' : text)
      for (var i = 0; i < str.length; i += 1) {
        hash ^= str.charCodeAt(i)
        hash = Math.imul(hash, 16777619)
      }
      return hash >>> 0
    }

    function rand01(seed) {
      var x = Math.sin(seed * 12.9898) * 43758.5453
      return x - Math.floor(x)
    }

    function fmtTime(ms) {
      if (!ms) return '—'
      var date = new Date(ms)
      var pad = function (n) { return n < 10 ? '0' + n : '' + n }
      return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
        ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
    }

    function fmtAgo(days) {
      var value = Number(days)
      if (!isFinite(value)) return '—'
      if (value < 1) return '今天'
      if (value < 30) return Math.round(value) + ' 天前'
      if (value < 365) return Math.round(value / 30) + ' 个月前'
      return (value / 365).toFixed(1) + ' 年前'
    }

    /** 收录时间：MM-DD HH:mm，比「3 天前」更好核对 */
    function fmtStamp(at) {
      var value = Number(at)
      if (!value) return '—'
      var d = new Date(value)
      var pad = function (n) { return (n < 10 ? '0' : '') + n }
      return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
    }

    /**
     * 人物的「最近动过」：印象什么时候被重写过，比收录时间有用得多。
     * 只在人物卡上用；没有 impressionAt（宿主还没重载 / 老数据）时退回 editedAt，再退回 createdAt。
     */
    function fmtTouched(entry) {
      var at = Number(entry && entry.impressionAt) || 0
      var label = '印象'
      if (!at) {
        at = Number(entry && entry.editedAt) || 0
        label = '改动'
      }
      if (!at) return fmtTime(entry && entry.createdAt)
      var days = Math.max(0, (Date.now() - at) / 86400000)
      return label + ' ' + fmtAgo(days) + '（' + fmtStamp(at) + '）'
    }

    function hexA(hex, alpha) {
      var clean = String(hex || '#ffffff').replace('#', '')
      if (clean.length === 3) clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]
      var r = parseInt(clean.slice(0, 2), 16)
      var g = parseInt(clean.slice(2, 4), 16)
      var b = parseInt(clean.slice(4, 6), 16)
      return 'rgba(' + r + ',' + g + ',' + b + ',' + alpha + ')'
    }

    // ---------- 记忆的「长相」 ----------
    var KIND_COLOR = {
      persona: '#ffd479',
      topic: '#ffbe6b',
      document: '#ffdc95',
      episode: '#7bf0d0',
      skill: '#c79bff',
      memory: '#ff9ecb',
      person: '#ffb08a',
      promise: '#ff8fb0',
      diary: '#8fb6ff',
      unknown: '#b9cdf0',
    }

    var KIND_LABEL = {
      persona: '人格',
      topic: '主题',
      document: '文档',
      episode: '对话',
      skill: '技能',
      memory: '记忆',
      person: '人物',
      promise: '约定',
      diary: '日记',
      unknown: '记忆',
    }

    var ZONE_COLOR = {
      core: '#ffd479',
      safe: '#7bf0d0',
      dissipating: '#ff9f7a',
      dust: '#8b93b8',
    }

    var LEVEL_TIP = ['原文', '摘要', '关键词', '残影', '消散']

    function colorOf(planet) {
      var base = KIND_COLOR[planet.kind] || KIND_COLOR.unknown
      if (planet.zone === 'dust') return '#8b93b8'
      if (planet.zone === 'dissipating') return mix(base, '#ff9f7a', 0.35)
      return base
    }

    function mix(a, b, t) {
      var pa = parseHex(a)
      var pb = parseHex(b)
      var r = Math.round(pa[0] + (pb[0] - pa[0]) * t)
      var g = Math.round(pa[1] + (pb[1] - pa[1]) * t)
      var bl = Math.round(pa[2] + (pb[2] - pa[2]) * t)
      return '#' + ((1 << 24) + (r << 16) + (g << 8) + bl).toString(16).slice(1)
    }

    function parseHex(hex) {
      var clean = String(hex || '#ffffff').replace('#', '')
      if (clean.length === 3) clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]
      return [parseInt(clean.slice(0, 2), 16), parseInt(clean.slice(2, 4), 16), parseInt(clean.slice(4, 6), 16)]
    }

    /** 两色混合：把记忆本身的颜色往白色提一提，画出来是「带一点色调的白点」 */
    function mixHex(a, b, t) {
      var ca = parseHex(a)
      var cb = parseHex(b)
      var channels = [0, 1, 2].map(function (index) {
        return Math.round(ca[index] + (cb[index] - ca[index]) * clamp(t, 0, 1))
      })
      return '#' + channels.map(function (value) {
        return ('0' + Math.max(0, Math.min(255, value)).toString(16)).slice(-2)
      }).join('')
    }

    function sizeOf(planet) {
      var base = 7.4
      if (planet.kind === 'persona') base = 9.2
      else if (planet.kind === 'episode') base = 6.6
      else if (planet.kind === 'skill') base = 6.2
      var byLevel = [1, 0.86, 0.7, 0.54, 0.34][planet.level] || 0.34
      var byUse = 0.82 + Math.min(0.5, (planet.uses || 0) * 0.07)
      var byImp = 0.9 + (planet.importance || 0) * 0.24
      return base * byLevel * byUse * byImp
    }

    /** 行星在轨道上的初始相位（由 id 决定，稳定不跳） */
    function phaseOf(planet) {
      return rand01(hashStr(planet.id) % 9973) * TAU
    }

    /**
     * 半径的屏幕映射：真实的 r 从 0.4 到 4.2 跨了一个数量级，直接线性画会把安全区压成一个小点，
     * 所以用对数拉伸内圈 —— 和望远镜画行星系时一个道理。两端对齐：r=0 仍是 0，r=R_OUT 仍是 R_OUT。
     */
    var R_MAP_K = 1.6
    function mapRadius(r, rOut) {
      var top = Math.log(1 + R_MAP_K * rOut)
      return rOut * (Math.log(1 + R_MAP_K * Math.max(0, r)) / top)
    }

    /** 每颗行星自己的偏心率与轨道倾角：轨道不是完美同心圆，盘面才像一层星河 */
    function orbitOf(planet, time, rSafe, rOut) {
      var inc = (rand01(hashStr(planet.id + ':i') % 9967) - 0.5) * 0.2
      var angle = planet.phase + time * omegaOf(planet, rSafe)
      var radius = mapRadius(planet.radius, rOut)
      return {
        x: Math.cos(angle) * radius,
        y: inc * Math.min(1, radius) + Math.sin(time * 0.8 + planet.phase) * 0.006 * radius,
        z: Math.sin(angle) * radius,
        angle: angle,
      }
    }

    /** 角速度：越靠内转得越快（开普勒式）。幂律保留，但整体压到「几乎不动」——
     *  星图是拿来看的，不是拿来转的：一圈要一分半钟，盯十秒才走一点点。 */
    function omegaOf(planet, rSafe) {
      var r = Math.max(0.45, planet.radius)
      return Math.min(0.11, 0.035 * Math.pow(rSafe / r, 1.5))
    }

    function spriteFor(color) {
      // 96px 的径向光晕，缓存起来复用
      var sprite = spriteFor.cache[color]
      if (sprite) return sprite
      var size = 96
      var canvas = document.createElement('canvas')
      canvas.width = size
      canvas.height = size
      var g = canvas.getContext('2d')
      var grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2)
      grad.addColorStop(0, hexA(color, 0.55))
      grad.addColorStop(0.22, hexA(color, 0.22))
      grad.addColorStop(0.52, hexA(color, 0.06))
      grad.addColorStop(1, hexA(color, 0))
      g.fillStyle = grad
      g.fillRect(0, 0, size, size)
      spriteFor.cache[color] = canvas
      return canvas
    }
    spriteFor.cache = {}

    // ---------- 投影 ----------
    function makeView(width, height, yaw, tilt, zoom) {
      return {
        width: width,
        height: height,
        cx: width / 2,
        cy: height * 0.5,
        yaw: yaw,
        tilt: tilt,
        zoom: zoom,
        cosYaw: Math.cos(yaw),
        sinYaw: Math.sin(yaw),
        cosTilt: Math.cos(tilt),
        sinTilt: Math.sin(tilt),
      }
    }

    /** 每帧同步投影缓存（cx/cy 与三角函数），view 对象本身保持不变以便保留 yaw/zoom */
    function syncView(view, width, height) {
      view.width = width
      view.height = height
      // 记忆轨道可以拖动：圆心 = 画布正中 + 拖动偏移。偏移由拖拽写进 view.orbitPanX/Y，
      // 只影响投影中心，缩放适配（每帧按画布算）完全不受影响，所以拖出去也不会切掉圈。
      view.cx = width / 2 + (view.orbitPanX || 0)
      view.cy = height * 0.5 + (view.orbitPanY || 0)
      view.cosYaw = Math.cos(view.yaw)
      view.sinYaw = Math.sin(view.yaw)
      view.cosTilt = Math.cos(view.tilt)
      view.sinTilt = Math.sin(view.tilt)
      return view
    }

    /** 世界坐标 (x, y, z) → 屏幕坐标；y 是「盘面以上的高度」 */
    function project(view, x, y, z) {
      if (view.flat) return { x: view.cx + x * view.zoom, y: view.cy + z * view.zoom, depth: 0, scale: 1 }
      var xr = x * view.cosYaw - z * view.sinYaw
      var zr = x * view.sinYaw + z * view.cosYaw
      var yr = y * view.cosTilt - zr * view.sinTilt
      var depth = y * view.sinTilt + zr * view.cosTilt
      var persp = 1 / (1 + depth * 0.055)
      return {
        x: view.cx + xr * view.zoom * persp,
        y: view.cy + yr * view.zoom * persp,
        depth: depth,
        scale: persp,
      }
    }

    /** 轨道半径 r 在屏幕上画成椭圆（盘面被倾斜后的投影） */
    function ringOf(view, r) {
      return { rx: r * view.zoom, ry: r * view.zoom * view.sinTilt }
    }

    function layoutScene(payload) {
      var planets = (payload.planets || []).map(function (planet) {
        return {
          id: planet.id,
          scope: planet.scope || 'self',
          kind: planet.kind,
          title: planet.title,
          radius: Number(planet.radius) || 4.2,
          retention: Number(planet.retention) || 0,
          level: Number(planet.level) || 0,
          levelName: planet.levelName,
          zone: planet.zone,
          text: planet.text || '',
          preview: planet.preview || planet.text || '',
          textLength: planet.textLength || 0,
          uses: planet.uses || 0,
          spaced: planet.spaced || 0,
          importance: Number(planet.importance) || 0.5,
          stabilityDays: planet.stabilityDays || 0,
          idleDays: planet.idleDays || 0,
          createdAt: planet.createdAt,
          lastUsedAt: planet.lastUsedAt,
          forgotten: !!planet.forgotten,
          source: planet.source || {},
          keywords: planet.keywords || [],
          phase: phaseOf(planet),
          color: colorOf(planet),
          size: sizeOf(planet),
        }
      })
      // 保留服务端半径，让档案刻度与时间机器的轨道变化一致。

      var zoneBands = (function () {
        var rSafe = Number(payload.params && payload.params.rSafe) || 1.55
        var rOut = Number(payload.params && payload.params.rOut) || 4.2
        var groups = { safe: 0, dissipating: 0, dust: 0 }
        for (var i = 0; i < planets.length; i += 1) {
          groups[planets[i].zone] = (groups[planets[i].zone] || 0) + 1
        }
        return {
          safe: { inner: 0.46, outer: rSafe * 0.94, color: '#7bf0d0', count: groups.safe },
          dissipating: { inner: rSafe * 1.05, outer: rOut * 0.95, color: '#ff9f7a', count: groups.dissipating },
          dust: { inner: rOut * 1.02, outer: rOut * 1.18, color: '#8b93b8', count: groups.dust },
        }
      })()

      var personas = (payload.personas || []).map(function (persona) {
        return {
          id: persona.id,
          title: persona.title,
          text: persona.text || '',
          kind: persona.kind,
          phase: phaseOf(persona),
          color: KIND_COLOR[persona.kind] || KIND_COLOR.persona,
        }
      })
      var core = (payload.core || []).map(function (item) {
        return {
          id: item.id,
          scope: item.scope || 'self',
          kind: item.kind,
          title: item.title,
          radius: Number(item.radius) || 0.36,
          retention: Number(item.retention) || 1,
          level: Number(item.level) || 0,
          levelName: item.levelName,
          zone: item.zone,
          text: item.text || '',
          preview: item.preview || item.text || '',
          uses: item.uses || 0,
          importance: Number(item.importance) || 0.7,
          createdAt: item.createdAt,
          lastUsedAt: item.lastUsedAt,
          impression: item.impression || '',
          keywords: item.keywords || [],
          phase: phaseOf(item),
          color: KIND_COLOR[item.kind] || '#ffd479',
          size: item.kind === 'persona' ? 5.2 : item.kind === 'diary' ? 4.1 : 3.8,
        }
      })
      return {
        planets: planets,
        personas: personas,
        core: core,
        watch: validManagerWatch(payload.watch) ? new Set(payload.watch) : null,
        displayName: payload.displayName || '助手',
        stats: payload.stats || {},
        params: payload.params || {},
        zoneBands: zoneBands,
        now: payload.now || Date.now(),
        // 这两个以前忘了往后传：心境徽章和关系连线一直是空的原因
        heart: payload.heart || null,
        heartSelf: payload.heartSelf || null,
        statsByScope: payload.statsByScope || null,
        relations: payload.relations || [],
        promises: payload.promises || [],
      }
    }

    function zoomFor(width, height, rOut) {
      var smallest = Math.min(width, height)
      return (smallest * 0.44) / Math.max(2.4, rOut)
    }

    // ---------- Memory Core · 画布的同级浮层，不重新挂载画布或重算相机 ----------
    var mcLocale, mcTranslate
    var MC_WORDS = {
      console: ['控制台','Console'], expand: ['展开','Expand'], collapse: ['收起','Collapse'],
      overview: ['系统总览','Overview'], schedule: ['记忆调度','Scheduling'], tokens: ['Token 管理','Tokens'],
      engine: ['检索引擎','Search'], maintenance: ['数据维护','Maintenance'], today: ['今日新增','New today'],
      hits: ['本轮召回','Recalled'], budget: ['组装 Token · 估算','Assembled · est.'], mode: ['调度模式','Mode'],
      auto: ['自动','Auto'], minimal: ['极简','Minimal'], saver: ['节能','Saver'], balanced: ['均衡','Balanced'],
      deep: ['深度','Deep'], custom: ['自定义','Custom'], apply: ['应用预算','Apply limit'],
      choose: ['注入预算','Memory limit'], configured: ['设置上限','Configured limit'], applied: ['本次段落','Current block'],
      help: ['自动模式默认上限 1,600。上下文占用达到 70% 或 88% 时，上限分别降至 800 或 300。缺少用量或窗口大小时沿用设置上限。','Auto starts at 1,600. At 70% or 88% context use the limit drops to 800 or 300. Without usage or context capacity, it uses the configured limit.'],
      scope: ['调度设置作用于此插件配置下的会话。主动检索的工具结果不计入注入预算。','Scheduling applies across sessions in this profile. On-demand search results are separate from the memory limit.'],
      rates: ['组装不代表已交付或实际计费。新写入的项目快照和检索、回查按文本分别估算，勿与回执相加。未含子任务和独立审核。','Assembly does not prove delivery or billing. New project snapshots and tool text are separate estimates. Do not add them to receipts. Excludes subagents and separate reviews.'],
      trend: ['有回执的请求 · 输入趋势','Reported input trend'], input: ['最近有回执的输入','Last reported input'], output: ['本轮回执输出','Turn output'],
      admitted:['本轮新增项目快照 · 估算','New project snapshots · est.'],
      projectHelp:['这里不展开项目原文。在桌面会话说“查看项目卡和来源”，或用“继续＋项目名”接续。','Ask to see project cards and sources in a desktop chat, or say “continue” with a project name.'],
      project: ['项目接续','Project brief'], receipts:['本轮有效回执','Turn receipts'], turnIn:['本轮回执输入','Turn input'],
      searchEstimate:['主动检索 · 估算','Search · est.'], expandEstimate:['原文及项目回查 · 估算','Source and project lookup · est.'],
      distribution: ['最近组装分布','Latest assembly'], hint: ['工具提示','Tool hints'], hot: ['常驻记忆','Pinned'],
      history: ['前三天','Prior 3 days'], recent: ['今天','Today'], skipped: ['跳过重复','Duplicates skipped'],
      included: ['组装条目','Assembled items'], emptyPlan: ['暂无可显示的组装分项。','No block breakdown available.'],
      waiting: ['等待桌面会话','Waiting for a desktop turn'], pending: ['等待召回','Awaiting recall'], scanning: ['轨迹扫描中','Scanning trace'],
      ready: ['就绪','Ready'], found: ['已召回','Recalled'], none: ['本轮暂无命中','No hits this turn'],
      desktop: ['最近一轮 · 桌面','Latest desktop turn'], bridge: ['图谱显示桥接轨迹，数值为桌面最近一轮。','Map shows a bridge trace. Numbers refer to the latest desktop turn.'],
      noUsage: ['本轮暂无有效模型用量回执。','No reported usage this turn.'], loading: ['正在读取…','Loading…'],
      offline: ['控制台未连接','Console offline'], retry: ['重试','Retry'], offlineHint: ['未读到控制台数据。若刚升级，请完全退出并重开 DSH。','No console data. After an upgrade, quit and reopen DSH.'],
      saving: ['保存中…','Saving…'], saved: ['已保存，下次组装记忆时生效。','Saved for the next memory assembly.'],
      invalid: ['请检查模式和预算范围。','Check the mode and limit.'], readOnly: ['当前宿主未开放配置写入。','This host has read-only settings.'],
      notApplied: ['设置尚未生效，请刷新核对。','Settings not applied. Refresh to check.'], saveFailed: ['保存未确认，请重试。','Save unconfirmed. Please retry.'],
      clear: ['清空检索缓存','Clear search cache'], cleared: ['已清空，下次检索会重新建立索引。','Cleared. The next search will rebuild the index.'],
      clearHint: ['仅释放分词缓存和内存索引，保留原始记忆、关系和累计统计。','Frees only the in-memory search index. Records, relations and cumulative counters stay intact.'],
      entries: ['缓存条目','Indexed records'], calls: ['检索次数','Queries'], successful: ['有命中的检索','Queries with hits'],
      mean: ['平均耗时','Mean latency'], last: ['最近耗时','Last latency'], reused: ['分词复用','Reused documents'],
      built: ['重新分词','Retokenized'], total: ['记录总数','Records'], sessionStats: ['自本次启动以来 · 桌面检索','Desktop queries since launch'],
      index: ['增量索引 · 全插件','Incremental index · all sessions'], dedup: ['自动去重已启用','Deduplication enabled'],
      details: ['查看召回条目','View recalled memories'], timeline: ['最近至多 16 次请求，含整个上下文。','Up to 16 recent requests, including all context.'],
      recordCheck: ['正在核对来源…','Checking source…'],
      recordLink: ['回查与纠错','Review and correct'],
      recordChanged: ['记录或访问范围已变化，旧内容已收起。请重新读取。','The record or access changed. Previous content is hidden. Reload to check.'],
      recordOffline: ['暂时读不到最新记录，旧内容已收起。请核对插件两端版本后重试。','Current records are unavailable. Old content is hidden. Check both plugin versions and retry.'],
      recordSaveUnknown: ['未确认保存结果。请先重读记录，核对后再操作。','Save not confirmed. Reload and check before trying again.'],
      recordSaved: ['已保存并核对新版本。','Saved and verified.'],
      recordBusy: ['记忆库正忙，本次没有提交。稍后可重试。','The store is busy. Nothing was committed. Try again shortly.'],
      recordInvalid: ['请检查标题、正文长度或人物称呼是否冲突。','Check the title, text length or conflicting names.'],
      recordReload: ['重新打开管理','Reopen manager'],
      recordOriginal: ['展开核对留存原话（只读）','Compare retained source (read-only)'],
      recordEdited: ['已修订正文','Revised text'],
      recordBody: ['记忆正文','Memory text'],
      recordWarning: ['修订文字后只展示新版，原会话不会改变。只调重要度仍可核对留存原话。','Text edits replace the displayed source, not the conversation. Changing only the weight keeps the retained source visible.'],
      recordUnchanged: ['没有改动，无需保存。','There are no changes to save.']
    }
    function mcText(key) {
      var value = mcTranslate && mcTranslate(key)
      return value && value !== key ? value : MC_WORDS[key][0]
    }
    var MC_MODES = ['auto', 'minimal', 'saver', 'balanced', 'deep']
    var MC_TABS = ['overview', 'schedule', 'tokens', 'engine', 'maintenance']
    function syncCoreTrace(last) {
      var ids = last && Array.isArray(last.ids) ? last.ids.slice() : [], key = last && last.key || ''
      var counts = Object.assign({}, last && last.counts || {})
      var changed = key !== traceView.key || ids.length !== traceView.hits.length ||
        ids.some(function (id, i) { return id !== traceView.hits[i] }) ||
        Object.keys(counts).some(function (id) { return counts[id] !== traceView.counts[id] }) ||
        Object.keys(traceView.counts).some(function (id) { return counts[id] !== traceView.counts[id] })
      Object.assign(traceView, { key: key, origin: last && last.origin, source: last && last.source,
        hits: ids, counts: counts, pending: !!(last && last.pending), replied: !!(last && last.replied), ready: !!last })
      traceView.revision = (traceView.revision || 0) + 1
      if (changed) traceReplay()
    }

    function MemoryConsole(props) {
      var t = mcText
      var [tab, setTab] = useState('')
      var [data, setData] = useState(null)
      var [offline, setOffline] = useState(false)
      var [refresh, setRefresh] = useState(0)
      var [notice, setNotice] = useState('')
      var [draft, setDraft] = useState(null)
      var [saving, setSaving] = useState(false)
      var panel = useRef(null), toggle = useRef(null), restore = useRef(null), body = useRef(null)
      var posting = useRef(false), alive = useRef(false)
      var expanded = !!tab
      function show(next, origin) {
        if (!expanded) restore.current = origin || toggle.current
        setTab(next)
      }
      function close() { setTab(''); setDraft(null) }
      function reload() { setRefresh(function (n) { return n + 1 }) }
      useLayoutEffect(function () {
        props.launch.current = show
        return function () { props.launch.current = null }
      }, [props.launch, expanded])
      useLayoutEffect(function () {
        if (!expanded) {
          var target = restore.current
          restore.current = null
          if (target) (target.isConnected && target.getClientRects().length ? target : toggle.current).focus({ preventScroll: true })
          return
        }
        toggle.current.focus({ preventScroll: true })
        function keys(e) {
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return }
          if (e.key !== 'Tab') return
          var list = Array.from(panel.current.querySelectorAll('button:enabled, select:enabled, input:enabled, summary, [tabindex="0"]'))
            .filter(function (el) { return el.getClientRects().length })
          var first = list[0], last = list[list.length - 1]
          if (!panel.current.contains(e.target) || (e.shiftKey ? e.target === first : e.target === last)) {
            e.preventDefault(); (e.shiftKey ? last : first).focus()
          }
        }
        document.addEventListener('keydown', keys, true)
        return function () { document.removeEventListener('keydown', keys, true) }
      }, [expanded])
      useLayoutEffect(function () { if (body.current) body.current.scrollTop = 0 }, [tab])
      useEffect(function () {
        alive.current = true
        return function () { alive.current = false }
      }, [])
      // Only ask for excerpts when expanded. At most one read in flight; inactive tabs sleep.
      useEffect(function () {
        var stopped = false, timer, request
        var url = API + '/core?scope=self' + (expanded ? '&detail=1' : '') + (props.trace ? '&trace=1' : '')
        async function pull() {
          clearTimeout(timer)
          if (stopped || request || document.hidden) return
          request = new AbortController()
          var timeout = setTimeout(function () { request.abort() }, 8000)
          try {
            var response = await fetch(url, { signal: request.signal, cache: 'no-store' })
            if (!response.ok) throw Error('core status ' + response.status)
            var snapshot = await response.json()
            if (!snapshot.ok || !snapshot.settings) throw Error('core data')
            if (stopped) return
            setOffline(false); setData(snapshot)
            if (props.trace) syncCoreTrace(snapshot.trace || null)
          } catch (error) {
            if (stopped) return
            setOffline(true); setData(null)
            // A newly served client can meet the previous host before a restart.
            if (props.trace && !request.signal.aborted) {
              try {
                var legacy = await fetch(API + '/trace?scope=self&limit=1', { signal: request.signal }).then(function (r) { return r.json() })
                var item = legacy.events && legacy.events[0]
                if (!stopped) syncCoreTrace(item && Object.assign({}, item, { counts: legacy.counts, replied: !!item.repliedAt, pending: !item.endedAt && item.source === 'none' }))
              } catch (ignored) { if (!stopped) syncCoreTrace(null) }
            }
            if (!props.trace || request.signal.aborted) { if (!stopped && props.trace) syncCoreTrace(null) }
          } finally {
            clearTimeout(timeout); request = null
            if (!stopped && !document.hidden) timer = setTimeout(pull, props.trace || expanded ? 2000 : 5000)
          }
        }
        function visible() { if (document.hidden) clearTimeout(timer); else pull() }
        document.addEventListener('visibilitychange', visible); pull()
        return function () {
          stopped = true; clearTimeout(timer); if (request) request.abort()
          document.removeEventListener('visibilitychange', visible)
        }
      }, [expanded, props.trace, refresh])
      useEffect(function () {
        if (!notice) return
        var timer = setTimeout(function () { setNotice('') }, ['saved','cleared'].includes(notice) ? 3600 : 8000)
        return function () { clearTimeout(timer) }
      }, [notice])
      async function change(input) {
        if (posting.current) return
        posting.current = true; setSaving(true); setNotice('')
        try {
          var result = await postJSON('/core', input, 'self')
          if (!alive.current) return
          if (!result.ok) setNotice(['invalid','readOnly','notApplied'].includes(result.error) ? result.error : 'saveFailed')
          else {
            setDraft(null); setNotice(input.action === 'clear' ? 'cleared' : 'saved')
            if (result.settings) setData(function (prev) { return prev && Object.assign({}, prev, { settings: result.settings }) })
          }
        } catch (error) { if (alive.current) setNotice('saveFailed') }
        finally { posting.current = false; if (alive.current) { setSaving(false); reload() } }
      }
      var round = data && data.round, plan = data && data.plan, usage = data && data.usage
      var settings = data && data.settings, search = data && data.search
      var mode = settings && settings.mode, limit = draft == null ? settings && settings.budget : draft
      var bridge = !!(props.trace && data && data.trace && data.trace.origin === 'qq')
      var busy = !!(round && !round.ended && !round.queried && !round.hits.length)
      var status = offline ? 'offline' : !data ? 'loading' : !round ? 'waiting' : busy ? (props.trace && !bridge ? 'scanning' : 'pending')
        : round.hits.length ? (round.ended ? 'ready' : 'found') : 'none'
      var message = offline ? 'offline' : saving ? 'saving' : status
      var feedback = !offline && notice
      var disabled = !data || !data.writable || saving || offline
      function fmt(n) { return n == null ? '—' : n.toLocaleString() }
      function note(key) { return h('p', { className: 'mc-note' }, t(key)) }
      function row(key, value) { return h('div', { className: 'mc-row' }, h('span', null, t(key)), h('strong', null, value)) }
      function rule(value, max) {
        return h('span', { className: 'mc-rule', 'aria-hidden': true }, h('i', { style: { width: Math.min(100, 100 * value / (max || 1)) + '%' } }))
      }
      function metric(key, value, next, extra) {
        return h(next ? 'button' : 'div', next ? { type: 'button', className: 'mc-cell mc-' + key,
          onClick: function (e) { show(next, e.currentTarget) }, title: t(next) } : { className: 'mc-cell mc-' + key },
          h('span', null, t(key)), h('strong', null, value), extra)
      }
      function presets() {
        return h('div', { className: 'mc-choices' }, MC_MODES.map(function (key, i) {
          return h('button', { type: 'button', key: key, disabled: disabled, 'aria-pressed': mode === key,
            onClick: function () { change({ action: 'set', mode: key }) } }, t(key), i ? ' · ' + [0,300,800,1600,3200][i] : '')
        }))
      }
      function slider() {
        return h('div', { className: 'mc-slider' }, h('label', null, t('choose'), ' · ', fmt(limit),
          h('input', { type: 'range', min: 300, max: 3200, step: 1, value: limit, disabled: disabled,
            onChange: function (e) { setDraft(Number(e.target.value)) } })),
          h('button', { type: 'button', disabled: disabled || draft == null,
            onClick: function () { change({ action: 'set', mode: 'custom', budget: limit }) } }, t('apply')))
      }
      function distribution() {
        if (!plan || !plan.parts) return note('emptyPlan')
        var parts=['project','hot','today','history','hint'].filter(function(k){ return Number.isFinite(plan.parts[k]) })
        if (!parts.length) return note('emptyPlan')
        return h(React.Fragment,null,h('div', { className: 'mc-parts' }, parts.map(function (k) {
          return h('div', { key: k }, h('span', null, t(k === 'today' ? 'recent' : k)), rule(plan.parts[k], plan.tokens), h('b', null, fmt(plan.parts[k])))
        })), parts.includes('project') && note('projectHelp'))
      }
      function trend() {
        var series = data.trend || [], high = Math.max(1, ...series)
        if (!series.length) return h(React.Fragment,null,row('receipts','—'),row('turnIn','—'),row('output','—'),note('noUsage'))
        var points = series.map(function (v, i) { return [5 + 270 * i / Math.max(1, series.length - 1), 58 - 50 * v / high] })
        return h(React.Fragment, null,
          h('svg', { viewBox: '0 0 280 64', className: 'mc-spark', role: 'img', 'aria-label': t('trend') + ': ' + series.join(', ') },
            h('path', { d: 'M0 8H280 M0 33H280 M0 58H280', fill: 'none', stroke: 'currentColor', opacity: .16 }),
            h('polyline', { points: points.join(' '), fill: 'none', stroke: 'currentColor', strokeWidth: 1.65 }),
            points.map(function (p,i) { return h('circle', { key:i, cx:p[0], cy:p[1], r:2.6, fill:'currentColor' }, h('title', null, fmt(series[i]))) })),
          row('input', fmt(series[series.length - 1])), row('receipts',fmt(usage?.receipts)),
          row('turnIn',fmt(usage?.input)),row('output', fmt(usage?.output)), !usage && note('noUsage'),note('timeline'))
      }
      function section() {
        if (offline) return h(React.Fragment, null, note('offlineHint'), h('button', { type:'button', onClick:function () { setNotice(''); reload() } }, t('retry')))
        if (!data || !search) return note('loading')
        if (tab === 'schedule') return h(React.Fragment, null,
          row('configured', t(mode) + ' · ' + fmt(settings.budget)), presets(), slider(), note('help'), note('scope'))
        if (tab === 'tokens') return h(React.Fragment, null,
          row('applied', plan ? t(plan.mode) + ' · ' + fmt(plan.tokens) + ' / ' + fmt(plan.budget) : '—'), distribution(),
          data.estimates && row('admitted',fmt(data.estimates.admitted)),
          data.estimates && row('searchEstimate',fmt(data.estimates.search)),data.estimates && row('expandEstimate',fmt(data.estimates.expand)),
          slider(), note('rates'), plan && plan.items && plan.items.length>0 && h('details', null,
            h('summary', null, t('included') + ' · ' + plan.items.length),
            plan.items.map(function (item) { return h('div', { className: 'mc-row', key: item.id }, h('span', null, item.label), h('b', null, '≈ ' + item.tokens)) })))
        if (tab === 'engine') return h(React.Fragment, null,
          h('h3', null, t('desktop'), round && ' · ' + new Date(round.at).toLocaleTimeString()),
          round && round.hits.length ? h('ol', { className: 'mc-list' }, round.hits.map(function (hit) {
            return h('li', { key: hit.id }, h('b', null, hit.label), hit.excerpt && hit.excerpt !== hit.label && h('p', null, hit.excerpt))
          })) : note(round ? busy ? 'pending' : 'none' : 'waiting'),
          h('div', { className: 'mc-grid' },
            h('div', null, h('h3', null, t('sessionStats')), row('calls', fmt(search.calls)), row('successful', fmt(search.found)),
              row('last', search.lastMs == null ? '—' : search.lastMs + ' ms'), row('mean', search.meanMs == null ? '—' : search.meanMs + ' ms')),
            h('div', null, h('h3', null, t('index')), row('entries', fmt(search.entries)), row('reused', fmt(search.hits)), row('built', fmt(search.misses)))))
        if (tab === 'maintenance') return h(React.Fragment, null,
          row('total', fmt(data.total)), row('entries', fmt(search.entries)), note('dedup'), note('clearHint'),
          h('button', { type: 'button', disabled: saving, onClick: function () { change({ action: 'clear' }) } }, t('clear')))
        return h(React.Fragment, null,
          h('div', { className: 'mc-grid' },
            h('div', null, h('h3', null, t('trend')), trend()),
            h('div', null, h('h3', null, t('distribution')), distribution(), plan && row('skipped', fmt(plan.duplicates)), note('rates'))),
          h('h3', null, t('mode')), presets(), slider(), note('scope'))
      }
      return h(React.Fragment, null,
        expanded && h('div', { className: 'mc-shade', 'aria-hidden': true, onClick: close }),
        h('section', { ref: panel, className: 'mc-panel' + (expanded ? ' mc-open' : '') + (busy ? ' mc-busy' : ''),
          role: expanded ? 'dialog' : 'region', 'aria-modal': expanded || undefined, 'aria-label': t('console') },
          h('div', { className: 'mc-bar' }, h('b', null, 'MEMORY CORE'),
            h('span', { role:'status', className:'mc-status', title:t(message), 'data-error': offline },
              h('i', { 'aria-hidden':true }), t(message), message === 'found' ? ' · ' + round.hits.length : ''),
            feedback && h('span', { className:'mc-feedback', role:'status', title:t(feedback), 'data-error': !['saved','cleared'].includes(feedback) }, t(feedback)),
            h('button', { type:'button', className:'mc-toggle', ref:toggle, 'aria-expanded': expanded,
              'aria-label': t(expanded ? 'collapse' : 'expand') + ' · ' + t('console'),
              onClick: function () { if (expanded) close(); else show('overview') } },
              h('span', { className:'mc-action' }, t(expanded ? 'collapse' : 'expand')),
              h('span', { className:'mc-compact' }, t('console')), h('span', { 'aria-hidden':true }, expanded ? ' ⌃' : ' ⌄'))),
          h('div', { className: 'mc-metrics' },
            metric('today', fmt(data && data.today)), metric('hits', fmt(round && round.hits.length), 'engine'),
            metric('budget', (plan ? '≈ ' + plan.tokens : '—') + ' / ' + (plan ? plan.budget : settings ? settings.budget : '—'), 'tokens', rule(plan && plan.tokens || 0, plan && plan.budget)),
            h('label', { className: 'mc-cell mc-mode' }, h('span', null, t('mode')),
              h('select', { value: mode || '', disabled: disabled, onChange: function (e) {
                var value = e.target.value
                if (value === 'custom') { show('schedule', e.currentTarget); return }
                change({ action:'set', mode:value })
              } }, !mode && h('option', { value:'' }, '—'), MC_MODES.concat('custom').map(function (key) {
                return h('option', { key:key, value:key }, t(key))
              })))),
          expanded && h(React.Fragment, null,
            h('nav', { className:'mc-tabs', 'aria-label':t('console') }, MC_TABS.map(function (key) {
              return h('button', { key:key, type:'button', 'aria-pressed': tab === key, onClick: function () { setTab(key) } }, t(key))
            })),
            h('div', { className:'mc-body', ref:body, tabIndex:0, 'aria-label': t(tab) },
              bridge && note('bridge'), data && !data.writable && note('readOnly'), feedback && note(feedback), section()))))
    }

    // ---------- 主面板 ----------

    /**
     * 外层护栏：面板一旦渲染抛错，React 的 slot 边界只会渲染一个看不见的
     * `<div data-slot-error>`（用户看到的就是「点了没反应」）。所以自己先抓住，
     * 把错误文本回报给宿主，并且渲染成一张看得见的报错卡。
     */
    function validManagerWatch(tags) {
      return Array.isArray(tags) && tags.every(validGeneration) && new Set(tags).size === tags.length
    }
    function managerCanKeep(previous, fresh) {
      if (!validManagerWatch(previous) || !validManagerWatch(fresh)) return false
      var present = new Set(fresh)
      return previous.every(function (stamp) { return present.has(stamp) })
    }
    function managerAccepts(scene, node, id) {
      if (!scene || !node || !id || node.id!==id || node.scope!=='self' || !validGeneration(node.watchTag)) return false
      var row = scene.atomById?.get(id)
      return !!row && row.kind===node.kind && row.level===node.level && scene.watch?.has(node.watchTag)===true
    }
    function managerOwnSave(previous, fresh, receipt) {
      if (!receipt || ![receipt.before,receipt.after].every(validGeneration) || receipt.before===receipt.after) return false
      return validManagerWatch(previous) && validManagerWatch(fresh) && previous.includes(receipt.before) &&
        fresh.includes(receipt.after) && !fresh.includes(receipt.before) &&
        managerCanKeep(previous.filter(function (tag) { return tag!==receipt.before }),fresh)
    }
    function recordSourceText(node, readOnly) {
      return !readOnly && node?.scope==='self' && node.level===0 && !node.forgotten && !node.editedAt &&
        validGeneration(node.editRevision) && typeof node.raw==='string' ? node.raw : ''
    }
    function recordChanges(node, form) {
      var patch = {}
      for (var key of ['title','text','impression','importance']) {
        if (key==='impression' && node.kind!=='person') continue
        var value = key==='importance' ? Number(form[key]) : form[key]
        if (value!==node[key]) patch[key]=value
      }
      return patch
    }
    function sourceLabel(source) {
      if (!source.full) return source.level===2 ? '关键词' : '摘要'
      return source.sourceKind==='raw' ? '留存原话' : mcText(source.sourceKind==='edited'?'recordEdited':'recordBody')
    }
    function recordLocator(snapshot, record, horizon) {
      if (snapshot?.view !== 'desktop' || horizon || !record || record.kind==='promise' || record.rawLevel !== 0 || record.forgotten ||
          ![record.sourceId,snapshot.generation,snapshot.contentStamp].every(validGeneration)) return null
      return {locate:record.sourceId,generation:snapshot.generation,contentStamp:snapshot.contentStamp}
    }
    // Invalidating this boundary unmounts the entire manager, including its
    // canvas, drawers and editor. No stale response can reopen the old tree.
    function ManagerGate(props) {
      var [notice,setNotice] = useState(props.locator ? 'recordCheck' : '')
      var [receipt,setReceipt] = useState(null)
      var alive = useRef(false), control = useRef(null)
      var invalidate = useCallback(function (reason) {
        if (!alive.current) return
        setReceipt(null); setNotice(reason || 'recordChanged')
      }, [])
      useLayoutEffect(function () {
        alive.current = true
        var request = new AbortController()
        if (props.locator) {
          timedAtlasRead(request.signal, async function (signal) {
            var response = await fetch(API + '/node?scope=self&' + new URLSearchParams(props.locator), {signal:signal,cache:'no-store'})
            if (!response.ok) return null
            return response.json()
          },8000).then(function (data) {
            if (request.signal.aborted) return
            if (data?.ok !== true || typeof data.id !== 'string' || !data.id || !validGeneration(data.editRevision)) return invalidate()
            setReceipt({id:data.id,revision:data.editRevision}); setNotice('')
          }).catch(function () { if (!request.signal.aborted) invalidate('recordOffline') })
        }
        return function () { alive.current = false; request.abort() }
      }, [])
      useLayoutEffect(function () { if (notice) control.current?.focus({preventScroll:true}) },[notice])
      if (!notice) return h(MemoryStar,{...props,initialRecord:receipt,invalidate:invalidate})
      var busy = notice === 'recordCheck'
      var buttonStyle = {padding:'7px 12px',background:'var(--dsw-alias-bg-layer-1)',border:'1px solid var(--dsw-alias-border-l2)',borderRadius:'7px',color:'var(--dsw-alias-label-primary)',cursor:'pointer'}
      return h('section',{role:busy?'status':'alert',style:{display:'grid',flex:'1 1 auto',alignContent:'center',justifyItems:'center',gap:14,padding:24,textAlign:'center',color:'var(--dsw-alias-label-primary)',background:'var(--dsw-alias-bg-base)'}},
        h('strong',null,mcText('atlasTitle')),h('span',null,mcText(notice)),
        busy ? h('progress',{'aria-label':mcText(notice)}) : h('button',{type:'button',style:buttonStyle,ref:control,onClick:props.reread},mcText('recordReload')),
        h('button',{type:'button',style:buttonStyle,onClick:props.backToAtlas},mcText('atlasBack')))
    }

    function MemoryStar(props) {
      try {
        return MemoryStarBody(props)
      } catch (error) {
        var message = String((error && error.message) || error)
        report('render-throw', { message: message, stack: String((error && error.stack) || '').slice(0, 900) })
        return h('div', {
          style: {
            position: 'fixed', left: '268px', top: '0px', right: '0px', bottom: '0px',
            overflow: 'auto', background: '#0b1020', color: '#ffc0c0', padding: '26px',
            font: '12px/1.6 "SFMono-Regular", Consolas, monospace', zIndex: 6,
            whiteSpace: 'pre-wrap',
          },
        }, DISPLAY_NAME + '渲染出错（BUILD ' + BUILD + '）\n\n' + message + '\n\n' + String((error && error.stack) || '').slice(0, 1600))
      }
    }

    function MemoryStarBody(props) {
      var rootRef = useRef(null)
      var [, setCoreLanguage] = useState(0)
      useEffect(function () {
        if (mcLocale) return mcLocale.subscribe(function () { setCoreLanguage(function (n) { return n + 1 }) })
      }, [])
      var canvasRef = useRef(null)
      var scopedRef = useRef(null)
      var selectedRef = useRef(null)
      var corePinnedRef = useRef(false)
      var openCoreRef = useRef(null)
      var filterRef = useRef('all')
      var tipRef = useRef(null)
      var viewRef = useRef({ flat: true, yaw: 0, tilt: Math.PI / 2, zoom: 70, auto: false })
      var graphRequest = useRef(0)
      var timeCache = useRef(new Map())
      var [previewVersion, setPreviewVersion] = useState(0)
      var currentModeRef = useRef(null)
      var hoverRef = useRef(null)
      var pinnedButtonRef = useRef(null)
      var regionPanelRef = useRef(null)
      var regionEntryRef = useRef(null)
      var regionLoadingRef = useRef(null)
      // 档案卡关掉只是收起卡，不等于解除固定（固定由单击/再单击/点空处控制）
      var [cardClosed, setCardClosed] = useState(!props.initialRecord)
      var pointerRef = useRef({ x: 0, y: 0, inside: false })
      var dragRef = useRef(null)
      var timeRef = useRef(0)
      // 记忆轨道单独一份缩放系数：原生那套 zoom 是给宇宙视角用的，这里只乘在适配半径上
      var orbitScaleRef = useRef(1)
      // 记忆轨道的平移：屏幕像素，圆心默认在画布正中。和「宇宙视角」那套 fieldX/fieldY 是两回事
      // （那套是盘面布局的平移），所以单独存一份，拖拽只动这一对。
      var orbitPanRef = useRef({ x: 0, y: 0 })
      // 每次重进图谱都换一个 epoch，用来认「这次重画成的那一帧」
      var mapEpochRef = useRef(0)
      // 岛屿推近的动画句柄：同一时间只跑一个，再点另一个岛就接管
      var tourRef = useRef(0)
      var inkRef = useRef(null)

      var [graph, setGraph] = useState(null)
      var [pending, setPending] = useState(true)
      // 同一份 ref 让光栅循环也能看到「这一轮还在读」，不必重挂 effect
      var pendingRef = useRef(pending)
      pendingRef.current = pending
      var [error, setError] = useState('')
      var [atDays, setAtDays] = useState(0)
      var [blueprint, setBlueprint] = useState(false)
      var [archive, setArchive] = useState(false)
      // 独立档案抽屉：只为「看一眼档案」服务，不改视图、不改相机、不改日期
      var [archiveDrawer, setArchiveDrawer] = useState(false)
      // 事件检索 / 日结：同一张卡、同一个日期，只读，不动视图/相机/日期。
      // sheetPlay 只在「打开」和「点了重播」时加一——搜索、换日期、翻页都不重播描线。
      var [daySheet, setDaySheet] = useState(false)
      var [sheetPlay, setSheetPlay] = useState(0)
      // 知识区：独立的纸面测绘视图，不占主图那几条轨道，也不参与 30/130 天
      var [kbSheet, setKbSheet] = useState(false)
      var [oldSheet, setOldSheet] = useState(props.atlasTool==='old')
      // 底栏「工具」那张浮层：真要接在原生 details 的 toggle 上，得拿到它和里面那块的真实节点
      var toolsDetailsRef = useRef(null)
      var toolsPopRef = useRef(null)
      var consoleLaunch = useRef(null)
      // The mood drawer and the canvas share one versioned graph and one watch.
      var [regionIndex, setRegionIndex] = useState(null)
      var [detailError, setDetailError] = useState('')
      var [peekDays, setPeekDays] = useState(null)
      var [selected, setSelected] = useState(props.initialRecord?.id || null)
      var initialRevision = useRef(props.initialRecord)
      var [detail, setDetail] = useState(null)
      var [detailPending, setDetailPending] = useState(false)
      var [detailVersion, setDetailVersion] = useState(0)
      var [hud, setHud] = useState({ hoverId: null })
      // 检索轨迹：默认关闭；只记浏览器本地偏好，不进库、不同步 QQ。
      var [traceOn, setTraceOn] = useState(function () {
        try { return window.localStorage.getItem(TRACE_PREF) === '1' } catch (error) { return false }
      })
      var [classicSkin, setClassicSkin] = useState(function () {
        try { return window.localStorage.getItem(MB_SKIN_PREF) !== 'original' } catch (_) { return true }
      })
      var [classicDark, setClassicDark] = useState(false)
      var [traceStatus, setTraceStatus] = useState('idle')
      var [traceHits, setTraceHits] = useState(0)
      var skinRevisionRef = useRef(0)
      var detailEpochRef = useRef(0)
      var archiveEpochRef = useRef(0)
      viewRef.current.classicSkin = classicSkin
      viewRef.current.classicDark = classicDark
      viewRef.current.skinRevision = skinRevisionRef.current
      viewRef.current.traceRevision = traceView.revision
      useLayoutEffect(function () {
        if (!classicSkin) return
        function syncTheme() { setClassicDark(classicReader(rootRef.current) === 'dark') }
        syncTheme()
        var observer = typeof MutationObserver === 'function' ? new MutationObserver(syncTheme) : null
        ;[document.documentElement, document.body].forEach(function (el) { if (observer && el) observer.observe(el, { attributes: true, attributeFilter: ['data-ds-dark-theme', 'style', 'class'] }) })
        var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null
        if (media) media.addEventListener('change', syncTheme)
        return function () { if (observer) observer.disconnect(); if (media) media.removeEventListener('change', syncTheme) }
      }, [classicSkin])
      var [auto, setAuto] = useState(false)
      var [nativeFull, setNativeFull] = useState(false)
      var [workspaceFull, setWorkspaceFull] = useState(false)
      var full = nativeFull || workspaceFull

      useEffect(function () {
        function onFs() { setNativeFull(document.fullscreenElement === rootRef.current) }
        document.addEventListener('fullscreenchange', onFs)
        return function () { document.removeEventListener('fullscreenchange', onFs) }
      }, [])
      useEffect(function () {
        if (!workspaceFull) return
        function onEscape(event) {
          if (event.key !== 'Escape' || event.defaultPrevented) return
          setWorkspaceFull(false)
        }
        document.addEventListener('keydown', onEscape)
        return function () { document.removeEventListener('keydown', onEscape) }
      }, [workspaceFull])
      // 底栏「工具」浮层的起笔：自己挂 toggle，不依赖点击事件（键盘、脚本都能开合）
      useToolInk(toolsDetailsRef, toolsPopRef)
      // 其余窗口（人物、档案、区域、人格区、记录卡…）统一由这里兜住
      useAutoSheetInk(rootRef)

      var [filter, setFilter] = useState('all')
      var [personForm, setPersonForm] = useState(null)
      var [coreOpen, setCoreOpen] = useState(false)
      var [coreTab, setCoreTab] = useState('diary')
      var [personOpen, setPersonOpen] = useState(false)
      var [zoneOpen, setZoneOpen] = useState(null)
      var [promiseOpen, setPromiseOpen] = useState(props.atlasTool==='promise')
      var [writeForm, setWriteForm] = useState(props.atlasTool==='note'?{kind:'memory',title:'',text:''}:null)
      useEffect(function(){if(props.atlasTool==='budget')consoleLaunch.current?.('overview')},[])
      var [finishing, setFinishing] = useState(false)
      var finishingRef = useRef(false)
      var [toast, setToast] = useState('')
      var [radar, setRadar] = useState(null)
      var [scope, setScope] = useState('self')
      // 情绪表的状态只有这一处来源：底栏按钮和表格本体共用同一份 cursor/hover，
      // 父级不再去读 MoodSheet 内部的闭包变量（那里根本没有）。
      var [moodCursor, setMoodCursor] = useState(null)
      var [moodHover, setMoodHover] = useState(null)

      var readOnly = blueprint || atDays > 0
      var graphKey = scope + ':' + atDays + ':' + readOnly
      currentModeRef.current = { graphKey: graphKey, at: atDays, readOnly: readOnly, scope: scope, selected: selected, cardOpen: !!selected && !cardClosed, regionIndex: regionIndex, mood: radar, workspaceFull: workspaceFull }
      var scene = graph && graph.key === graphKey ? graph.scene : null
      viewRef.current.blueprint = readOnly
      viewRef.current.clock = atDays
      var previewDays = peekDays !== null && peekDays !== atDays ? peekDays : readOnly && atDays > 0 ? 0 : null
      // 两颗恒星分家：画布只拿到当前这颗的行星/核心/心
      var scopedScene = useMemo(function () {
        if (!scene) return null
        var owns = function (item) { return (item.scope || 'self') === scope }
        var planets = (scene.planets || []).filter(owns)
        var core = (scene.core || []).filter(owns)
        var atomById = new Map(planets.concat(core).map(function (item) { return [item.id, item] }))
        return {
          ...scene,
          planets: planets,
          core: core,
          atomById: atomById,
          relations: (scene.relations || []).filter(function (rel) { return atomById.has(rel.from) && atomById.has(rel.to) }),
          // 约定也跟着分：桌面这颗只显示我的，她那边只显示她的
          promises: (scene.promises || []).filter(function (item) { return (item.scope || 'self') === scope }),
          heart: scope === 'her' ? scene.heart : scene.heartSelf,
          heartOther: scope === 'her' ? scene.heartSelf : scene.heart,
        }
      }, [scene, scope])
      scopedRef.current = scopedScene
      var previewKey = scope + ':' + previewDays
      viewRef.current.preview = scopedScene && !radar && previewDays !== null ? timeCache.current.get(previewKey) : null
      viewRef.current.peek = previewKey
      viewRef.current.peekDays = previewDays
      viewRef.current.scope = scope
      viewRef.current.field = !readOnly
      hoverRef.current = hud.hoverId
      viewRef.current.recallTrace = !!traceOn && !radar && (classicSkin || !readOnly)

      // 笔触控制器只建一次，读的都是 ref，不随渲染重建
      if (!inkRef.current) {
        inkRef.current = createInkMotion({
          // 根节点自己就是 .ms-atlas，querySelector 只找后代会永远返回空，
          // 那样三屏的笔触一次都起不来（atlas-93 的首个发布阻塞就是这个）
          atlas: function () { return rootRef.current || null },
          key: function () { return currentModeRef.current ? currentModeRef.current.graphKey : '' },
          orbitScale: function () { return orbitScaleRef.current || 1 },
          busy: function () { return !!pendingRef.current || !scopedRef.current },
        })
      }
      var ink = inkRef.current

      function openAtlas(next, days, moodEntry) {
        detailEpochRef.current += 1
        archiveEpochRef.current += 1
        fieldClearMagnet(viewRef.current)
        setPeekDays(null); setRadar(null); setCoreOpen(false); setZoneOpen(null); setHud({ hoverId: null })
        setPersonOpen(false); setPromiseOpen(false); setWriteForm(null); setPersonForm(null)
        corePinnedRef.current = false
        setBlueprint(next === 'blueprint')
        // 图纸模式进来就自己转起来，不用再手动点「开始运行」
        setAuto(next === 'blueprint')
        setArchive(next === 'archive'); setRegionIndex(null)
        setArchiveDrawer(false); setDaySheet(false); setKbSheet(false); setOldSheet(false); setMoodHover(null)
        if (next !== 'blueprint' || regionIndex !== null) setSelected(null)
        // 从情绪/档案回到图谱：先把相机放回正中，再重新勾勒一遍（从别处回来不算重进）
        if (next === 'overview' && !days && !moodEntry) {
          resetField(viewRef.current)
          viewRef.current.fieldTouched = false
          viewRef.current.fieldDragging = false
          dragRef.current = null
          pointerRef.current = { x: 0, y: 0, inside: false }
          viewRef.current.mapEpoch = mapEpochRef.current + 1
          mapEpochRef.current = viewRef.current.mapEpoch
          // 若这一下会顺带重读（atDays 要变），起笔交给 load，别在这里抢跑
          if (!atDays) ink.map({ scope: scope, readOnly: false, scene: scopedRef.current, view: { fieldScale: 1, fieldX: 0, fieldY: 0 }, epoch: viewRef.current.mapEpoch })
        }
        // 进记忆轨道：盘面本身没换数据，这里起笔，等这一帧画成再交叠
        if (next === 'blueprint') {
          orbitScaleRef.current = 1
          // 每次进来都从正中开始：上一次拖到的位置不跨次保留，免得一进来就是偏的
          orbitPanRef.current = { x: 0, y: 0 }
          ink.orbit({ scope: scope, scene: scopedRef.current })
        }
        setAtDays(days || 0)
      }

      useEffect(function () {
        if (radar || previewDays === null || timeCache.current.has(previewKey)) return
        var controller = new AbortController()
        var timer = setTimeout(function () {
          fetch(API + '/graph?scope=' + scope + '&at=' + previewDays, { signal: controller.signal })
            .then(function (r) { return r.json() }).then(function (json) {
              if (!controller.signal.aborted && json && json.ok) {
                var layout = layoutScene(json)
                timeCache.current.set(previewKey, new Map(layout.planets.map(function (p) { return [p.id, p] })))
                if (viewRef.current.peek === previewKey) viewRef.current.preview = timeCache.current.get(previewKey)
              }
            }).catch(function () {})
        }, 180)
        return function () { clearTimeout(timer); controller.abort() }
      }, [scope, radar, previewDays, previewVersion])

      // —— 自检：首次挂载时把根容器/父容器/画布的实际尺寸回报给宿主 ——
      // 复用宿主已有的定位兜底；如果槽位给出可靠尺寸，则只占槽位区域。
      var [overlay, setOverlay] = useState(function () { return { left: sidebarWidth(), top: 50, right: 0, bottom: 0 } })
      useEffect(function () {
        var root = rootRef.current
        if (!root) return
        var parent = root.parentElement
        function measureSlot() {
          var left = sidebarWidth(), top = 50, right = 0, bottom = 0
          var rect = parent && parent.getBoundingClientRect()
          if (rect && rect.width >= 260 && rect.height >= 320 && rect.left > 0 && rect.left < window.innerWidth - 260) {
            left = rect.left; top = Math.max(0, rect.top)
            right = Math.max(0, window.innerWidth - rect.right)
            bottom = Math.max(0, window.innerHeight - rect.bottom)
          }
          setOverlay(function (last) { return last.left === left && last.top === top && last.right === right && last.bottom === bottom ? last : { left: left, top: top, right: right, bottom: bottom } })
        }
        measureSlot()
        window.addEventListener('resize', measureSlot)
        var layoutWatch = parent && typeof ResizeObserver === 'function' ? new ResizeObserver(measureSlot) : null
        if (layoutWatch) layoutWatch.observe(parent)
        var timer = setTimeout(function () {
          report('mount', {
            build: BUILD,
            mode: 'overlay',
            sidebarWidth: sidebarWidth(),
            viewport: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio || 1 },
            root: boxOf(root),
            parent: boxOf(parent),
            grandparent: boxOf(parent && parent.parentElement),
            canvas: boxOf(canvasRef.current),
          })
        }, 500)
        return function () { clearTimeout(timer); window.removeEventListener('resize', measureSlot); if (layoutWatch) layoutWatch.disconnect() }
      }, [])

      useEffect(function () {
        function onError(event) {
          report('error', { build: BUILD, message: String(event && event.message), stack: String(event && event.error && event.error.stack).slice(0, 600) })
        }
        function onReject(event) {
          report('rejection', { build: BUILD, message: String(event && event.reason && (event.reason.message || event.reason)).slice(0, 400) })
        }
        window.addEventListener('error', onError)
        window.addEventListener('unhandledrejection', onReject)
        return function () {
          window.removeEventListener('error', onError)
          window.removeEventListener('unhandledrejection', onReject)
        }
      }, [])

      // —— 取数据 ——
      var watchRef = useRef(null), watchCheck = useRef(null), graphController = useRef(null)
      useLayoutEffect(function () {
        var root = rootRef.current, disposed = false, timer = 0, current = null, obscured = false
        function cover(on) {
          if (!root) return
          root.inert = on; root.style.visibility = on ? 'hidden' : ''
          obscured = on
        }
        async function check() {
          if (disposed || document.hidden || current || !watchRef.current) return
          clearTimeout(timer)
          var request = current = new AbortController(), expected = watchRef.current
          try {
            var data = await timedAtlasRead(request.signal, async function (signal) {
              var r = await fetch(API + '/graph?scope=self&watch=1' + (expected.preview ? '&at=' + expected.at : ''),{cache:'no-store',signal:signal})
              if (!r.ok) throw Error('offline')
              return r.json()
            },8000)
            if (disposed || request.signal.aborted || expected !== watchRef.current) return
            if (data?.ok !== true || data.scope !== 'self' || !managerCanKeep(expected.tags,data.watch)) { cover(true); props.invalidate(); return }
            expected.tags = data.watch
            if (!document.hidden && obscured) cover(false)
          } catch (_) {
            if (!disposed && !request.signal.aborted && expected === watchRef.current) { cover(true); props.invalidate('recordOffline') }
          } finally {
            if (current === request) current = null
            if (!disposed && !document.hidden && !current) { clearTimeout(timer); timer = setTimeout(check,5500) }
          }
        }
        function visibility() {
          clearTimeout(timer); current?.abort(); current = null
          if (document.hidden) cover(true)
          else if (watchRef.current) void check()
          else if (!graphController.current) cover(false)
        }
        watchCheck.current = function (pause) {
          current?.abort(); current=null; clearTimeout(timer)
          if (!pause) void check()
        }
        document.addEventListener('visibilitychange',visibility)
        if (document.hidden) cover(true)
        return function () {
          disposed = true; watchCheck.current = null; clearTimeout(timer); current?.abort(); graphController.current?.abort()
          document.removeEventListener('visibilitychange',visibility)
        }
      }, [])
      var load = useCallback(function (refresh, at, preview, owner, receipt) {
        var request = ++graphRequest.current
        if (receipt) watchCheck.current?.(true)
        graphController.current?.abort()
        var controller = graphController.current = new AbortController()
        setPending(true)
        setError('')
        // 取数和描线并行：先在固定岛位上起笔，数据到了再由同一支笔把正片带出来
        if (!currentModeRef.current.mood) {
          if (!preview && !at) ink.map({ scope: owner, readOnly: false, scene: null, view: null, epoch: viewRef.current.mapEpoch })
          else ink.orbit({ scope: owner, scene: null })
        }
        var param = '?scope=' + owner + (preview || at ? '&at=' + at : refresh ? '&refresh=1' : '')
        return timedAtlasRead(controller.signal,async function (signal) {
            var response = await fetch(API + '/graph' + param,{signal:signal,cache:'no-store'})
            if (!response.ok) throw Error('graph')
            return response.json()
          },20000)
          .then(function (json) {
            if (controller.signal.aborted || request !== graphRequest.current) return null
            if (!json || !json.ok) throw new Error(json && json.error === 'owner required' ? '请在已登录的 DSH 桌面窗口打开记忆图谱。' : '读取失败')
            if (json.scope !== owner) throw new Error('记录范围不匹配，请重试。')
            if (owner !== 'self' || !validManagerWatch(json.watch)) throw Error('graph watch')
            var old = watchRef.current
            if (old && old.at === at && old.preview === preview && !managerCanKeep(old.tags,json.watch)) {
              if (preview || !managerOwnSave(old.tags,json.watch,receipt)) setArchiveDrawer(false)
              setDaySheet(false); setZoneOpen(null); setCoreOpen(false)
              setPersonOpen(false); setPromiseOpen(false); setPersonForm(null); setOldSheet(false); setHud({hoverId:null})
              timeCache.current.clear(); setDetail(null); detailEpochRef.current += 1
              setDetailVersion(function (n) { return n+1 })
            }
            watchRef.current = {tags:json.watch,at:at,preview:preview}
            void watchCheck.current?.()
            var next = layoutScene(json)
            setGraph({ key: owner + ':' + (at || 0) + ':' + Boolean(preview || at), scene: next })
            if (currentModeRef.current.mood) { setPending(false); return next }
            // 这里只交数据，不再第二次起笔：过渡实例在请求发起时已经建好，
            // 由它自己等这一帧真画出来再交叠（重复 begin 会把起点重置、把描线掐断）
            // 图纸模式：整张盘放大一档，安全区 / 消散区这两块带子才看得清
            var zoomBoost = (preview || at) ? 1.28 : 1
            viewRef.current.zoom = zoomFor(
              (canvasRef.current ? canvasRef.current.clientWidth : 900),
              (canvasRef.current ? canvasRef.current.clientHeight : 700),
              next.params && next.params.rOut ? next.params.rOut : 4.2
            ) * zoomBoost
            setError('')
            setPending(false)
            return next
          })
          .catch(function (error2) {
            if (controller.signal.aborted || request !== graphRequest.current) return null
            setGraph(null); setDetail(null); scopedRef.current=null
            timeCache.current.clear(); detailEpochRef.current += 1; ink.cancel(); syncCoreTrace(null)
            props.invalidate('recordOffline')
            setError(String((error2 && error2.message) || error2))
            setPending(false)
            return null
          })
      }, [])

      useEffect(function () {
        load(false, atDays, readOnly, scope)
        return function () { graphRequest.current += 1; graphController.current?.abort() }
      }, [scope, atDays, readOnly, load])

      function reloadCurrent(receipt) {
        var current = currentModeRef.current
        timeCache.current.clear()
        setPreviewVersion(function (version) { return version + 1 })
        return load(true, current.at, current.readOnly, current.scope,
          validGeneration(receipt?.before) && validGeneration(receipt?.after) ? receipt : null)
      }
      function acceptDetail(node) {
        var current = currentModeRef.current
        if (node && !current.readOnly && current.scope === scope && current.cardOpen && current.selected === node.id) {
          detailEpochRef.current += 1
          setDetail(null); setDetailPending(true)
        }
      }

      // —— 关机前按一下：把今天还没并进记忆的日记/对话写进她的记忆文件 ——
      var finishDay = useCallback(function () {
        if (finishingRef.current) return
        finishingRef.current = true
        setFinishing(true)
        setToast('正在写…')
        report('finish-click', { at: Date.now() })
        fetch(API + '/finish?scope=her', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
          .then(function (response) { return response.json() })
          .then(function (json) {
            if (!json || !json.ok) throw new Error((json && json.error) || '没写成功')
            var parts = []
            if (json.diaries) parts.push('日记 ' + json.diaries + ' 条')
            if (json.episodes) parts.push('对话 ' + json.episodes + ' 条')
            setToast(parts.length ? '已写进记忆：' + parts.join('、') : '今天没有新的东西')
            report('finish-ok', { diaries: json.diaries, episodes: json.episodes })
            return reloadCurrent()
          })
          .catch(function (error2) {
            setToast('没写成功：' + String((error2 && error2.message) || error2))
            report('finish-fail', { message: String((error2 && error2.message) || error2) })
          })
          .then(function () {
            finishingRef.current = false
            setFinishing(false)
          })
      }, [load])

      var detailModeRef = useRef('')
      // —— 点开一颗星，拉它的详情 ——
      useEffect(function () {
        setDetail(null)
        setDetailError('')
        var open = !!selected && !cardClosed && !radar
        setDetailPending(open)
        if (!open || !scopedScene) return
        if (!scopedScene.atomById.has(selected)) {
          setDetailPending(false)
          if (readOnly) setDetailError('这条记录不在当前推演范围内。')
          else props.invalidate()
          return
        }
        var controller = new AbortController()
        var epoch = detailEpochRef.current
        var pinned = !readOnly && scope==='self' && initialRevision.current?.id===selected ? initialRevision.current.revision : ''
        timedAtlasRead(controller.signal,async function (signal) {
            var response = await fetch(API + '/node?scope=' + scope + '&id=' + encodeURIComponent(selected) + (readOnly ? '&at=' + atDays : '') + (pinned ? '&revision='+pinned : ''), {signal:signal,cache:'no-store'})
            if (response.status===401 || response.status===403) throw Error('denied')
            return response.json()
          },8000)
          .then(function (json) {
            var current = currentModeRef.current
            if (controller.signal.aborted || epoch !== detailEpochRef.current || !current.cardOpen || current.mood || current.selected !== selected || current.graphKey !== graphKey) return
            if (pinned && (json?.ok!==true || json.node?.editRevision!==pinned || json.node?.level!==0)) return props.invalidate()
            if (scopedRef.current!==scopedScene) return
            if (json?.ok!==true || !managerAccepts(scopedScene,json.node,selected)) return props.invalidate()
            initialRevision.current=null; detailModeRef.current = graphKey; setDetail(json.node)
            setDetailPending(false)
          })
          .catch(function () {
            if (!controller.signal.aborted && epoch === detailEpochRef.current) { setDetail(null); setDetailPending(false); props.invalidate('recordOffline') }
          })
        return function () { controller.abort() }
      }, [selected, cardClosed, radar, graphKey, detailVersion, scopedScene])

      // —— 画布：动画 + 交互 ——
      useEffect(function () {
        var canvas = canvasRef.current
        if (!canvas) return
        var context = canvas.getContext('2d')
        if (!context) return
        viewRef.current.reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
        var frame = 0
        var width = 0
        var height = 0
        var dpr = 1

        function resize() {
          if (!canvas) return
          var rect = canvas.getBoundingClientRect()
          var w = Math.max(1, rect.width), h = Math.max(1, rect.height)
          var scale = Math.min(2, window.devicePixelRatio || 1)
          if (w === width && h === height && scale === dpr) return false
          fieldClearMagnet(viewRef.current)
          width = w; height = h; dpr = scale
          canvas.width = Math.round(width * dpr)
          canvas.height = Math.round(height * dpr)
          return true
        }
        resize()
        var observer = typeof ResizeObserver === 'function' ? new ResizeObserver(function () {
          if (!resize()) return
          var observed = scopedRef.current
          viewRef.current.zoom = zoomFor(width, height, (observed && observed.params && observed.params.rOut) || 4.2)
        }) : null
        if (observer) observer.observe(canvas)

        var last = 0
        var drawFailed = false
        var drawKey = null
        function loop(now) {
          frame = requestAnimationFrame(loop)
          var v = viewRef.current, p = pointerRef.current
          // 记忆轨道：半径按画布贴边适配（外圈加刻度永远不出框），再乘用户缩放。
          // 回看某一天时要放大一档，但放大后必须仍然整圈可见——
          // 所以先算适配，再按画布硬上限截一次：矮画布/全屏下也不会把外圈切出画布。
          if (!v.field && !v.classicSkin) {
            var fitScene = scopedRef.current
            var fitR = (fitScene && fitScene.params && fitScene.params.rOut) || 4.2
            var orbitBoost = v.clock > 0 ? 1.28 : 1
            var fitZoom = orbitFit(width, height, fitR)
            // 拖动过的圈允许出框（用户就是要把它挪出去看），所以硬上限只在没拖时用
            var capZoom = (Math.min(width, height) / 2 - 26) / Math.max(.01, fitR)
            var panning = !!(v.orbitPanX || v.orbitPanY)
            v.zoom = Math.min(fitZoom * orbitBoost, panning ? Infinity : capZoom) * (orbitScaleRef.current || 1)
          }
          var key = [scopedRef.current, width, height, dpr, v.zoom, v.blueprint, v.field, v.fieldScale, v.fieldX, v.fieldY, v.orbitPanX, v.orbitPanY, v.guide, v.preview, v.peek,
            hoverRef.current, selectedRef.current, p.x, p.y, p.inside, p.pointerType, filterRef.current, v.fieldMagnet, v.fieldDragging, v.reduced, v.fieldLines, v.mapEpoch,
            // 检索轨迹是持续光流：开着就得按固定节奏重画，否则 drawKey 命中会把动画帧跳掉
            v.classicSkin, v.classicDark, v.skinRevision, traceView.revision,
            v.recallTrace && !v.classicSkin ? Math.floor(now / 50) : 0]
          var animating = !v.reduced && ((v.atlasFocus && performance.now() - v.lockStart < 310) ||
            (v.lakeFocus && performance.now() - v.lakeStart < 460) || v.fieldDragging || v.fieldSettle)
          if (!v.auto && !(v.classicSkin && !v.field) && !animating && drawKey && key.every(function (item, i) { return item === drawKey[i] })) return
          drawKey = key
          var dt = last ? Math.min(0.08, (now - last) / 1000) : 0.016
          last = now
          v.fieldFrameDelta = dt
          if (viewRef.current.auto) timeRef.current += dt
          try {
            draw(context, width, height, dpr, scopedRef.current, viewRef.current, hoverRef.current,
              selectedRef.current, pointerRef.current, timeRef.current, corePinnedRef.current, filterRef.current)
            // 真画完这一帧才记下「这一帧确实存在」，笔触动画只认它；
            // 场景为空（刚切归属、还没读到数据）时不上报，免得拿空帧把描线收掉
            if (scopedRef.current) ink.paint({
              canvas: canvas, scene: scopedRef.current, key: currentModeRef.current ? currentModeRef.current.graphKey : '',
              scope: currentModeRef.current ? currentModeRef.current.scope : '',
              field: !!viewRef.current.field, fieldScale: viewRef.current.fieldScale, fieldX: viewRef.current.fieldX,
              fieldY: viewRef.current.fieldY, epoch: viewRef.current.mapEpoch,
              zoom: viewRef.current.zoom, cx: viewRef.current.cx, cy: viewRef.current.cy, at: now,
            })
            drawFailed = false
          } catch (error) {
            if (!drawFailed) {
              drawFailed = true
              report('draw-throw', { message: String((error && error.message) || error), stack: String((error && error.stack) || '').slice(0, 700) })
            }
          }
          var tip = tipRef.current
          var anchor = viewRef.current.hoverPoint
          if (tip) {
            if (anchor) {
              var rect = canvas.getBoundingClientRect(), rootBox = rootRef.current.getBoundingClientRect()
              var originX = rect.left - rootBox.left
              var originY = rect.top - rootBox.top
              var tipWidth = tip.offsetWidth || 300
              var tipHeight = tip.offsetHeight || 90
              var wantX = originX + anchor.x + 18
              var wantY = originY + anchor.y - tipHeight - 14
              var maxX = rootBox.width - tipWidth - 12
              var maxY = rootBox.height - tipHeight - 12
              if (wantX > maxX) wantX = originX + anchor.x - tipWidth - 18
              if (wantY < 12) wantY = originY + anchor.y + 20
              tip.style.transform = 'translate(' + Math.round(Math.max(8, Math.min(maxX, wantX))) + 'px,' +
                Math.round(Math.max(8, Math.min(maxY, wantY))) + 'px)'
            } else {
              tip.style.transform = 'translate(-9999px,-9999px)'
            }
          }
        }
        frame = requestAnimationFrame(loop)
        return function () {
          cancelAnimationFrame(frame)
          if (observer) observer.disconnect()
        }
        // 依赖 radar：进情绪页会卸载 <canvas>，回来时是一块新的 DOM 节点。
        // 用 [] 只会绑住第一次那颗 canvas，之后看到的永远是白板。
      }, [radar])

      // 选中态同步给渲染循环
      useEffect(function () { selectedRef.current = selected }, [selected])
      useEffect(function () { filterRef.current = filter; fieldClearMagnet(viewRef.current) }, [filter])
      useEffect(function () { viewRef.current.auto = auto }, [auto])
      // 归属/会话变了：上一轮的点位和计数不能留在画面上（那是别人的检索）
      useEffect(function () {
        syncCoreTrace(null)
        traceView.started = 0
        setTraceStatus('idle'); setTraceHits(0)
      }, [scope])
      // 经典画面使用同一份只读 /core 快照。即使原版控制台隐藏，也只在轨迹开启时读取。
      // 切皮肤只切颜料；这里不触发任何记忆读写。
      useEffect(function () {
        if (!classicSkin || !traceOn || radar || scope !== 'self') return
        var stopped = false, timer = 0, request = null
        setTraceStatus('loading')
        syncCoreTrace(null); setTraceHits(0)
        async function pull() {
          clearTimeout(timer)
          if (stopped || request || document.hidden) return
          request = new AbortController()
          var current = request
          var timeout = setTimeout(function () { current.abort() }, 8000)
          try {
            var response = await fetch(API + '/core?scope=self&trace=1', { signal: current.signal, cache: 'no-store' })
            if (!response.ok) throw Error('trace status ' + response.status)
            var snapshot = await response.json()
            if (!snapshot || !snapshot.ok || !snapshot.settings) throw Error('trace snapshot')
            if (!stopped && request === current) {
              var live = snapshot.trace || null
              syncCoreTrace(live)
              setTraceHits(live && Array.isArray(live.ids) ? live.ids.length : 0)
              setTraceStatus(live && live.pending ? 'pending' : 'ready')
            }
          } catch (error) {
            if (stopped || request !== current) return
            syncCoreTrace(null)
            setTraceHits(0)
            setTraceStatus('offline')
            if (current.signal.aborted) return
            // 旧宿主未提供 /core 时退回已有只读事件端点；不把早期轨迹当成仍在进行。
            try {
              var legacy = await fetch(API + '/trace?scope=self&limit=1', { signal: current.signal, cache: 'no-store' }).then(function (r) { return r.json() })
              var item = legacy && legacy.events && legacy.events[0]
              if (!stopped && request === current) {
                syncCoreTrace(item ? Object.assign({}, item, { counts: legacy.counts || {}, replied: !!item.repliedAt, pending: false }) : null)
                setTraceHits(item && Array.isArray(item.ids) ? item.ids.length : 0)
                setTraceStatus('ready')
              }
            } catch (_) { if (!stopped && request === current) { syncCoreTrace(null); setTraceHits(0); setTraceStatus('offline') } }
          } finally {
            clearTimeout(timeout)
            if (request === current) request = null
            if (!stopped && !document.hidden) timer = setTimeout(pull, 2000)
          }
        }
        function visible() { if (document.hidden) clearTimeout(timer); else pull() }
        document.addEventListener('visibilitychange', visible)
        pull()
        return function () {
          stopped = true
          clearTimeout(timer); if (request) request.abort(); request = null
          document.removeEventListener('visibilitychange', visible)
        }
      }, [classicSkin, traceOn, radar, scope])
      // 轨迹与控制台共用一次读请求，动画仍由原画布绘制。

      // 进情绪页：sheet 一提交就挂进入态并起笔，不延后（延后会让真内容先闪一下）
      useLayoutEffect(function () {
        if (!radar) return
        ink.mood()
        return function () { ink.cancel() }
      }, [radar, scope])

      // Opening from mood refreshes the shared baseline without moving the camera.
      useEffect(function () {
        if (archiveDrawer && radar && scopedRef.current && !pendingRef.current) void reloadCurrent()
      }, [archiveDrawer, radar])

      // 布局一变描线坐标就失效；卸载时也不能把画布留在页面上
      useEffect(function () {
        function onResize() { ink.cancel() }
        window.addEventListener('resize', onResize)
        return function () {
          window.removeEventListener('resize', onResize)
          if (tourRef.current) { cancelAnimationFrame(tourRef.current); tourRef.current = 0 }
          ink.cancel()
        }
      }, [])

      // 面板开会时补一圈钴蓝：卡片、抽屉、弹窗都一样
      useEffect(function () {
        var host = rootRef.current
        if (!host) return
        return installPanelInk(host)
      }, [])

      // —— 指针交互 ——
      useEffect(function () {
        var canvas = canvasRef.current
        if (!canvas) return

        function localPoint(event) {
          var rect = canvas.getBoundingClientRect()
          return { x: event.clientX - rect.left, y: event.clientY - rect.top }
        }

        // —— 贴边漫游：指针压到画布 48px 边带里停留 180ms 就开始匀速推画面，回中/离开 60ms 内停 ——
        var edge = { dir: null, timer: 0, raf: 0, last: 0 }
        function edgeStop() {
          if (edge.timer) { clearTimeout(edge.timer); edge.timer = 0 }
          if (edge.raf) { cancelAnimationFrame(edge.raf); edge.raf = 0 }
          edge.dir = null
        }
        function edgeTick(now) {
          edge.raf = 0
          if (!edge.dir) return
          var v = viewRef.current
          if (!v.field) { edgeStop(); return }
          var dt = Math.min(48, now - (edge.last || now))
          edge.last = now
          v.fieldTouched = true
          fieldClearMagnet(v)
          v.fieldX = (v.fieldX || 0) + edge.dir.x * 76 * dt / 1000
          v.fieldY = (v.fieldY || 0) + edge.dir.y * 76 * dt / 1000
          fieldConstrain(v, width2(), height2())
          edge.raf = requestAnimationFrame(edgeTick)
        }
        function edgeCheck(x, y) {
          var v = viewRef.current
          if (!v.field || dragRef.current) { edgeStop(); return }
          var w = width2(), h = height2(), band = 48
          var dx = x < band ? 1 : (x > w - band ? -1 : 0)
          var dy = y < band ? 1 : (y > h - band ? -1 : 0)
          if (!dx && !dy) { edgeStop(); return }
          if (edge.dir && edge.dir.x === dx && edge.dir.y === dy) return
          if (edge.timer) { clearTimeout(edge.timer); edge.timer = 0 }
          edge.dir = { x: dx, y: dy }
          edge.timer = setTimeout(function () {
            edge.timer = 0
            if (!edge.raf) { edge.last = 0; edge.raf = requestAnimationFrame(edgeTick) }
          }, 180)
        }

        function onDown(event) {
          if (event.button !== 0) return
          edgeStop()
          // 手一按上去就接管相机：推近动画让位给拖拽
          if (tourRef.current) { cancelAnimationFrame(tourRef.current); tourRef.current = 0 }
          var point = localPoint(event)
          var pan = orbitPanRef.current || { x: 0, y: 0 }
          dragRef.current = { x: point.x, y: point.y, moved: 0, vx: viewRef.current.fieldX || 0, vy: viewRef.current.fieldY || 0, ox: pan.x, oy: pan.y }
          canvas.setPointerCapture && canvas.setPointerCapture(event.pointerId)
        }

        function onMove(event) {
          var point = localPoint(event)
          pointerRef.current = { x: point.x, y: point.y, inside: true, pointerType: event.pointerType }
          if (event.pointerType === 'touch') fieldClearMagnet(viewRef.current)
          var drag = dragRef.current
          if (drag) {
            var dx = point.x - drag.x
            var dy = point.y - drag.y
            drag.moved = Math.max(drag.moved, Math.hypot(dx, dy))
            if (!viewRef.current.field && drag.moved > 3) {
              // 记忆轨道：按住就整圈跟着手走。圆心偏移存在 orbitPanRef 里，
              // 每帧由 syncView 加到画布正中；缩放适配仍是每帧按画布重算，
              // 所以这里不担心「拖远了圈被切」——只在拖回来时自动落回原位。
              var ov = viewRef.current
              var px = drag.ox + dx, py = drag.oy + dy
              // 出界手感：最多拖到画布外半个直径，再拖就软性抵抗，松手也不会丢
              var limX = width2() * .5, limY = height2() * .5
              if (Math.abs(px) > limX) px = px > 0 ? limX + (px - limX) * .15 : -limX + (px + limX) * .15
              if (Math.abs(py) > limY) py = py > 0 ? limY + (py - limY) * .15 : -limY + (py + limY) * .15
              orbitPanRef.current = { x: px, y: py }
              ov.orbitPanX = px; ov.orbitPanY = py
              canvas.style.cursor = 'grabbing'
              if (hoverRef.current) { hoverRef.current = null; setHud({ hoverId: null }) }
            }
            if (viewRef.current.field && drag.moved > 5) {
              var v = viewRef.current; v.fieldDragging=true; v.fieldTouched=true; fieldClearMagnet(v)
              v.fieldX=clamp(drag.vx+dx,-width2()*3,width2()*3); v.fieldY=clamp(drag.vy+dy,-height2()*3,height2()*3)
              fieldConstrain(v,width2(),height2())
              if (hoverRef.current) { hoverRef.current=null;setHud({hoverId:null}) }
            }
            return
          }
          var view = viewRef.current
          var fieldScene = scopedRef.current
          var activeFilter = filterRef.current
          var hit = view.field && fieldScene && event.pointerType !== 'touch'
            ? pickField(width2(), height2(), fieldScene, view, point.x, point.y, activeFilter, { at: performance.now(), pointerId: event.pointerId })
            : pick(canvas, width2(), height2(), fieldScene, view, point.x, point.y, activeFilter)
          canvas.style.cursor = hit ? 'pointer' : ''
          if (hit) edgeStop()
          else edgeCheck(point.x, point.y)
          if ((hit ? hit.id : null) !== hoverRef.current) {
            hoverRef.current = hit ? hit.id : null
            setHud({ hoverId: hit ? hit.id : null })
          }
        }

        function width2() { return canvas ? Math.max(1, canvas.getBoundingClientRect().width) : 900 }
        function height2() { return canvas ? Math.max(1, canvas.getBoundingClientRect().height) : 700 }

        function onUp(event) {
          var drag = dragRef.current
          dragRef.current = null
          if (!viewRef.current.field && drag && drag.moved > 3) {
            // 记忆轨道松手：位置留在原地，只把光标还原。
            // 不在这里做「吸附回中」——用户拖到哪就是要看哪，吸回去反而像没拖成。
            canvas.style.cursor = ''
            return
          }
          if (viewRef.current.field && viewRef.current.fieldDragging) {
            viewRef.current.fieldDragging = false
            if (drag && drag.moved > 5) { setHud({ hoverId: null }); return }
          }
          if (!drag || drag.moved > 5 || event.button !== 0) return
          var point = localPoint(event)
          if (Math.hypot(point.x - drag.x, point.y - drag.y) > 5) return
          var hit = pick(canvas, width2(), height2(), scopedRef.current, viewRef.current, point.x, point.y, filterRef.current)
          if (hit && hit.kind === 'hub') {
            openRegion(hit.island.i)
            return
          }
          if (!hit && viewRef.current.field) { setSelected(null); return }
          if (!hit) {
            // 点空处：如果落在恒星上，就把「人格核」名字钉住（再点一次取消）
            var sceneNow = scopedRef.current
            var rCore = (sceneNow && sceneNow.params && sceneNow.params.rCore) || 0.4
            var rOut = (sceneNow && sceneNow.params && sceneNow.params.rOut) || 4.2
            var zoom = viewRef.current.zoom
            var starRadius = lakeRadius(rCore, rOut, zoom)
            // 恒星跟着拖走的圈一起走：命中判定也用平移后的圆心
            var cx = width2() / 2 + (viewRef.current.orbitPanX || 0)
            var cy = height2() * 0.5 + (viewRef.current.orbitPanY || 0)
            if (Math.hypot(point.x - cx, point.y - cy) < starRadius) {
              corePinnedRef.current = true
              setSelected(null)
              // 恒星本身是「记忆海」：最近三天常驻的那批；人格核改从左栏点开
              setCoreOpen(false)
              setZoneOpen('sea')
              return
            }
            corePinnedRef.current = false
          } else {
            corePinnedRef.current = false
          }
          if (hit && viewRef.current.field) {
            setRegionIndex(null)
            if (!matchFilter(hit, filterRef.current)) setFilter('all')
          }
          if (hit && hit.kind === 'promise') {
            setCoreOpen(false)
            setZoneOpen(null)
            setPersonOpen(false)
            if (viewRef.current.blueprint) return
            setPromiseOpen(true)
            setSelected(null)
            return
          }
          if (hit) { setCoreOpen(false); setZoneOpen(null); setPersonOpen(false); setPromiseOpen(false) }
          // 单击固定并直开档案；同一处再点解除，点另一处转移。
          if (hit && selectedRef.current !== hit.id) openRecord(hit.id)
          else { setSelected(null); setCardClosed(true) }
        }

        function onLeave() {
          dragRef.current = null
          edgeStop()
          canvas.style.cursor = ''
          pointerRef.current.inside = false
          fieldClearMagnet(viewRef.current)
          viewRef.current.fieldDragging = false
          hoverRef.current = null
          setHud({ hoverId: null })
        }

        function onWheel(event) {
          event.preventDefault()
          var factor = Math.exp(-event.deltaY * 0.0012)
          var v = viewRef.current
          if (v.field) {
            // 用户自己滚轮：推近动画立刻停手，镜头交回给手
            if (tourRef.current) { cancelAnimationFrame(tourRef.current); tourRef.current = 0 }
            var p=localPoint(event)
            var delta=clamp(event.deltaY,-350,350)*(event.deltaMode===1?.043:.00145)
            fieldZoomAt(v,width2(),height2(),Math.exp(-delta),p.x,p.y)
            pointerRef.current={x:p.x,y:p.y,inside:true}
            fieldClearMagnet(v)
            hoverRef.current=null
            canvas.style.cursor=''
            setHud({hoverId:null,scale:v.fieldScale||1});return
          }
          // 记忆轨道：只缩放适配半径的倍率，外圈永远留在画布里
          zoomOrbit(v, factor, width2(), height2())
        }

        /** 键盘：方向键平移，Shift+方向键换选标记，Enter 打开，Esc 关卡后回到图上 */
        function onKey(event) {
          var v = viewRef.current
          var pan = 36 * (event.shiftKey ? 2 : 1)
          var moves = { ArrowLeft: [pan, 0], ArrowRight: [-pan, 0], ArrowUp: [0, pan], ArrowDown: [0, -pan] }
          if (moves[event.key]) {
            event.preventDefault()
            if (tourRef.current) { cancelAnimationFrame(tourRef.current); tourRef.current = 0 }
            fieldClearMagnet(v)
            if (event.shiftKey && v.field) {
              var layout = scopedRef.current ? fieldLayout(scopedRef.current) : null
              if (!layout) return
              var scale = v.fieldScale || 1, filter = filterRef.current
              var reps = fieldRepresentatives(layout, filter, scale)
              var hubs = layout.islands.filter(function (isl) { return fieldHubAvailable(isl, v.scope) })
              var pool = scale < 1.48 && (!filter || filter === 'all') ? hubs
                : hubs.concat(layout.dots.filter(function (n) { return reps.has(n.id) }))
              if (!pool.length) return
              var at = -1
              for (var pi = 0; pi < pool.length; pi += 1) {
                var key = pool[pi].id || ('#hub:' + pool[pi].i)
                if (key === hoverRef.current) { at = pi; break }
              }
              var dir = (event.key === 'ArrowRight' || event.key === 'ArrowDown') ? 1 : -1
              var next = pool[(at < 0 ? (dir > 0 ? 0 : pool.length - 1) : (at + dir + pool.length) % pool.length)]
              var nextKey = next.id || ('#hub:' + next.i)
              pointerRef.current = { x: pointerRef.current.x, y: pointerRef.current.y, inside: false }
              hoverRef.current = nextKey
              setHud({ hoverId: nextKey })
              return
            }
            v.fieldX = (v.fieldX || 0) + moves[event.key][0]
            v.fieldY = (v.fieldY || 0) + moves[event.key][1]
            fieldConstrain(v, width2(), height2())
            if (v.field) {
              pointerRef.current = { x: pointerRef.current.x, y: pointerRef.current.y, inside: false }
              setHud({ hoverId: null })
              return
            }
            // 记忆轨道：方向键也平移整圈，和拖拽共用同一份偏移
            var kp = orbitPanRef.current || { x: 0, y: 0 }
            var knx = kp.x - moves[event.key][0], kny = kp.y - moves[event.key][1]
            orbitPanRef.current = { x: knx, y: kny }
            v.orbitPanX = knx; v.orbitPanY = kny
            pointerRef.current = { x: pointerRef.current.x, y: pointerRef.current.y, inside: false }
            setHud({ hoverId: null })
            return
          }
          if (event.key === 'Enter' && hoverRef.current) {
            event.preventDefault()
            var current = hoverRef.current
            if (typeof current === 'string' && current.indexOf('#hub:') === 0) {
              openRegion(Number(current.slice(5)))
            } else {
              setRegionIndex(null)
              var entry = scopedRef.current && v.field ? fieldLayout(scopedRef.current).byId.get(current) : null
              if (entry && entry.p.kind === 'promise') {
                setPromiseOpen(true); setSelected(null); setCardClosed(true)
                return
              }
              openRecord(current)
              setCoreOpen(false); setZoneOpen(null); setPersonOpen(false); setPromiseOpen(false)
            }
            return
          }
          if (event.key === 'Escape') {
            if (dragRef.current) { event.preventDefault(); dragRef.current = null; return }
            if (selectedRef.current && currentModeRef.current.cardOpen) {
              event.preventDefault()
              closeRecord(true)
              return
            }
            if (currentModeRef.current.regionIndex !== null) {
              event.preventDefault(); closeRegion(true); return
            }
            if (currentModeRef.current.workspaceFull) return
            if (selectedRef.current) { event.preventDefault(); setSelected(null); return }
            if (hoverRef.current) { hoverRef.current = null; setHud({ hoverId: null }) }
            return
          }
          if (event.key === '+' || event.key === '=') { event.preventDefault(); zoomBy(1.28) }
          if (event.key === '-') { event.preventDefault(); zoomBy(1 / 1.28) }
        }

        canvas.addEventListener('keydown', onKey)
        canvas.addEventListener('pointerdown', onDown)
        canvas.addEventListener('pointermove', onMove)
        canvas.addEventListener('pointerup', onUp)
        canvas.addEventListener('pointerleave', onLeave)
        canvas.addEventListener('pointercancel', onLeave)
        canvas.addEventListener('lostpointercapture', onLeave)
        canvas.addEventListener('wheel', onWheel, { passive: false })
        return function () {
          canvas.removeEventListener('keydown', onKey)
          canvas.removeEventListener('pointerdown', onDown)
          canvas.removeEventListener('pointermove', onMove)
          canvas.removeEventListener('pointerup', onUp)
          canvas.removeEventListener('pointerleave', onLeave)
          canvas.removeEventListener('pointercancel', onLeave)
          canvas.removeEventListener('lostpointercapture', onLeave)
          canvas.removeEventListener('wheel', onWheel)
          edgeStop()
        }
      }, [radar])

      var hoverPlanet = useMemo(function () {
        if (!hud.hoverId || !scene) return null
        return scene.planets.find(function (p) { return p.id === hud.hoverId }) ||
          scene.core.find(function (p) { return p.id === hud.hoverId }) || null
      }, [hud.hoverId, scene])

      var stats = (scene && scene.statsByScope && scene.statsByScope[scope]) || (scene && scene.stats) || {}
      // 分区计数直接从当前这颗恒星的行星上数：服务端的 counts 是全量的，
      // 始终以当前可见记录为准。
      var zones = (function () {
        var out = { core: 0, safe: 0, dissipating: 0, dust: 0 }
        var list = []
        if (scopedScene && scopedScene.planets) list = list.concat(scopedScene.planets)
        if (scopedScene && scopedScene.core) list = list.concat(scopedScene.core)
        for (var i = 0; i < list.length; i += 1) {
          var key = list[i].zone
          if (key in out) out[key] += 1
        }
        return out
      })()
      var params = (scene && scene.params) || {}
      var timeTravel = params.timeTravel || [0, 50, 100, 200, 400]

      /** 上面那排数字本身就是开关：点一下只显示这一类 */
      function railRing(label, desc, color, click, active) {
        return ring(label, desc, color, click, active, function (on) { viewRef.current.guide = on ? label : null })
      }
      function hudChip(key, label, value, color, onClick, hint) {
        var on = filter === key
        var handler = (!readOnly && onClick) || function () { setFilter(on ? 'all' : key) }
        return h('button', {
          key: key,
          type: 'button',
          className: on ? 'ms-hud-chip ms-hud-chip-on' : 'ms-hud-chip',
          'aria-pressed': onClick && !readOnly ? undefined : on,
          onPointerEnter: function () { viewRef.current.guide = key },
          onPointerLeave: function () { viewRef.current.guide = null },
          onFocus: function () { viewRef.current.guide = key },
          onBlur: function () { viewRef.current.guide = null },
          onClick: handler,
          title: hint || ('只看' + label),
        },
          h('i', { className: 'ms-hud-dot', style: { background: color } }),
          label,
          h('b', null, String(value))
        )
      }

      // 提示显示 3.6 秒自己消失
      useEffect(function () {
        if (!toast) return undefined
        var timer = setTimeout(function () { setToast('') }, 3600)
        return function () { clearTimeout(timer) }
      }, [toast])

      openCoreRef.current = function (tab) { setZoneOpen(null); setCoreTab(tab || 'diary'); setCoreOpen(true) }

      /** 一颗心一个徽章：点一下弹出九维雷达 */
      function heartChip(which, heart, label) {
        if (!heart || !heart.modeCn) return null
        var color = HEART_COLORS[heart.mode] || '#ffd479'
        var active = !heartDockClosed && radar === which
        return h('button', {
          key: 'heart-' + which,
          type: 'button',
          className: 'ms-hud-chip ms-hud-heart' + (active ? ' is-open' : ''),
          style: { borderColor: color, color: color },
          title: (heart.hint ? heart.hint + ' · ' : '') + '点开看九维',
          onClick: function (event) {
            event.stopPropagation()
            setRadar(active ? null : which)
          },
        },
          h('i', { className: 'ms-hud-dot', style: { background: color } }),
          label,
          h('b', null, heart.modeCn)
        )
      }

      function heartChips() {
        var heart = scope === 'her' ? (scene && scene.heart) : (scene && scene.heartSelf)
        if (!heart) return null
        return h('span', { className: 'ms-hearts' }, heartChip(scope, heart, scopeName))
      }

      var [heartDockClosed, setHeartDockClosed] = useState(false)

      function ctxCard() {
        var usage = scene && scene.contextUsage
        if (!usage || !usage.used) return null
        var limit = Number(usage.limit) || 952000
        var pct = Math.max(0, Math.min(1, usage.used / limit))
        var ringR = 26
        var circ = 2 * Math.PI * ringR
        var tint = pct > 0.8 ? '#ff8f8f' : (pct > 0.55 ? '#ffd479' : '#7bf0d0')
        return h('div', { className: 'ms-ctx-card' },
          h('div', { className: 'ms-ctx-label' }, '上下文'),
          h('svg', { width: 76, height: 76, viewBox: '0 0 76 76' },
            h('circle', { cx: 38, cy: 38, r: ringR, fill: 'none', stroke: 'rgba(120,150,200,0.22)', strokeWidth: 5 }),
            h('circle', {
              cx: 38, cy: 38, r: ringR, fill: 'none', stroke: tint, strokeWidth: 5, strokeLinecap: 'round',
              strokeDasharray: circ, strokeDashoffset: circ * (1 - pct),
              transform: 'rotate(-90 38 38)',
            }),
            h('text', {
              x: 38, y: 40, textAnchor: 'middle', dominantBaseline: 'middle',
              fill: tint, fontSize: 17, fontWeight: 700,
            }, String(Math.round(pct * 100)) + '%')
          ),
          h('div', { className: 'ms-ctx-sub' }, Math.round(Number(usage.used) / 1000) + 'K / ' + Math.round(limit / 1000) + 'K')
        )
      }
      var heartDocked = null
      if (scene) {
        var whichHeart = radar || scope
        heartDocked = whichHeart === 'self' ? (scene.heartSelf || null) : (scene.heart || null)
      }

      function toggleFull() {
        var box = rootRef.current
        if (!box) return
        if (workspaceFull) { setWorkspaceFull(false); return }
        if (document.fullscreenElement === box) {
          if (document.exitFullscreen) document.exitFullscreen().catch(function () { setToast('请按 Esc 退出全屏。') })
          return
        }
        if (!box.requestFullscreen || document.fullscreenEnabled === false) { setWorkspaceFull(true); return }
        try {
          box.requestFullscreen().catch(function () { if (rootRef.current === box) setWorkspaceFull(true) })
        } catch (_) { setWorkspaceFull(true) }
      }

      var ctxUsage = scene && scene.contextUsage
      var ctxRing = null
      if (ctxUsage && ctxUsage.used) {
        var limit = Number(ctxUsage.limit) || 952000
        var pct = Math.max(0, Math.min(1, ctxUsage.used / limit))
        var ringR = 15
        var circumference = 2 * Math.PI * ringR
        ctxRing = h('span', { className: 'ms-ctx', title: '上下文已用 ' + Math.round(pct * 100) + '%' },
          h('svg', { width: 38, height: 38, viewBox: '0 0 38 38' },
            h('circle', { cx: 19, cy: 19, r: ringR, fill: 'none', stroke: 'rgba(120,150,200,0.25)', strokeWidth: 3 }),
            h('circle', {
              cx: 19, cy: 19, r: ringR, fill: 'none',
              stroke: pct > 0.8 ? '#ff8f8f' : (pct > 0.55 ? '#ffd479' : '#7bf0d0'),
              strokeWidth: 3, strokeLinecap: 'round',
              strokeDasharray: circumference,
              strokeDashoffset: circumference * (1 - pct),
              transform: 'rotate(-90 19 19)',
            })
          ),
          h('em', null, Math.round(pct * 100) + '%')
        )
      }

      var mode = readOnly ? 'blueprint' : (selected || archive || regionIndex !== null ? 'archive' : 'overview')
      var recordOpen = !radar && !!selected && !cardClosed
      var visibleDetail = recordOpen && detailModeRef.current === graphKey && managerAccepts(scopedScene,detail,selected) ? detail : null
      var indexOpen = !radar && archive && !selected
      var region = !readOnly && !radar && regionIndex !== null && scopedScene ? fieldLayout(scopedScene).islands[regionIndex] : null
      var regionVisible = !!region && !recordOpen && !promiseOpen
      var hasPanel = recordOpen || indexOpen || !!region
      var regionItems = useMemo(function () { return fieldRegionItems(region) }, [region])
      useEffect(function () {
        if (!regionVisible || !regionPanelRef.current) return
        var panel = regionPanelRef.current
        var row = regionEntryRef.current
        var target = row && panel.contains(row) ? row : panel.querySelector('.ms-card-close')
        if (target) target.focus({ preventScroll: true })
      }, [regionVisible, regionIndex])
      useEffect(function () {
        if (region && recordOpen && !visibleDetail && regionLoadingRef.current) {
          regionLoadingRef.current.focus({ preventScroll: true })
        }
      }, [region, recordOpen, visibleDetail, selected])
      function openRegion(index) {
        var live = currentModeRef.current
        var island = scopedRef.current && fieldLayout(scopedRef.current).islands[index]
        if (!live || live.readOnly || !island || !fieldHubAvailable(island, live.scope)) return
        detailEpochRef.current += 1
        regionEntryRef.current = null
        setRegionIndex(index); setArchive(false); setSelected(null); setDetail(null); setCardClosed(true)
        setArchiveDrawer(false); setDaySheet(false)
        setCoreOpen(false); setZoneOpen(null); setPersonOpen(false); setPromiseOpen(false)
        setWriteForm(null); setPersonForm(null); setHud({ hoverId: null }); setToast('')
        // 点岛屿就当于对着这块滚了一下滚轮：平滑推近，区域挪到档案卡左边看得见的地方
        flyToIsland(island)
      }
      function closeRegion(restoreFocus) {
        detailEpochRef.current += 1
        regionEntryRef.current = null
        setRegionIndex(null); setSelected(null); setDetail(null); setCardClosed(true); setPromiseOpen(false)
        if (restoreFocus && canvasRef.current) canvasRef.current.focus({ preventScroll: true })
      }
      function openRecord(id) {
        // 画布上点开一条时把抽屉让开，免得两张卡叠在同一块
        detailEpochRef.current += 1
        setArchiveDrawer(false); setDaySheet(false)
        setDetail(null); setDetailError('')
        setSelected(id)
        setCardClosed(false)
      }
      function closeRecord(restoreFocus) {
        detailEpochRef.current += 1
        setCardClosed(true)
        setDetail(null)
        if (currentModeRef.current && currentModeRef.current.regionIndex !== null) {
          setSelected(null)
        } else if (restoreFocus && pinnedButtonRef.current) pinnedButtonRef.current.focus({ preventScroll: true })
      }
      function onRecordKey(event) {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        closeRecord(true)
      }
      var indexItems = !radar && archive && scopedScene ? archiveItems(scopedScene, filter, readOnly) : []
      function switchScope(next) {
        if (next === scope) return
        detailEpochRef.current += 1
        archiveEpochRef.current += 1
        graphRequest.current += 1
        // 换归属时停掉还没跑完的推近，别把上一颗恒星的相机带过去
        if (tourRef.current) { cancelAnimationFrame(tourRef.current); tourRef.current = 0 }
        setScope(next); setGraph(null); setError(''); setPending(!radar)
        setSelected(null); setDetail(null); setCardClosed(true); setArchive(false); setRegionIndex(null); setFilter('all'); setHud({ hoverId: null }); setZoneOpen(null)
        setArchiveDrawer(false); setDaySheet(false)
        setPeekDays(null); setPersonOpen(false); setCoreOpen(false); setPromiseOpen(false)
        setWriteForm(null); setPersonForm(null); setToast('')
        // 情绪那两格状态也属于「当前归属」：不跟着清，切过去会先闪一眼上一边的
        // 选中日期和悬停维度，底栏的「回到最新」禁用态也会错。
        setMoodCursor(null); setMoodHover(null)
        timeCache.current.clear()
        resetField(viewRef.current)
        // 换归属：上一归属的描线立刻作废，新一版从自己的 epoch 起笔，绝不跨归属续画
        ink.cancel()
        viewRef.current.mapEpoch = mapEpochRef.current + 1
        mapEpochRef.current = viewRef.current.mapEpoch
      }
      function scopeButton(owner, label) {
        return h('button', { key: owner, type: 'button', className: 'ms-atlas-tab', 'aria-pressed': scope === owner,
          onClick: function () { switchScope(owner) } }, label)
      }
      function tab(label, id) {
        return h('button', { key: id, type: 'button', className: 'ms-atlas-tab', 'aria-pressed': radar ? id === 'mood' : mode === id,
          onClick: function () { openAtlas(id, id === 'blueprint' ? atDays : 0); if (id === 'mood') setRadar(true) } }, label)
      }

      var sceneTotal = (scopedScene && ((scopedScene.planets || []).length + (scopedScene.core || []).length)) || 0
      var sceneIslands = scopedScene ? fieldLayout(scopedScene, readOnly).islands : []
      var sceneClusters = sceneIslands.filter(function (isl) { return isl.count > 0 }).length
      var timeZoneSummary = readOnly ? '' : sceneIslands.filter(function (isl) { return FIELD_TIME_ZONES.has(isl.i) })
        .map(function (isl) { return isl.name + ' ' + isl.count + ' 条' }).join('，')
      var scopeName = scene && scene.displayName || '助手'
      var kindCount = (function () {
        var out = { all: sceneTotal, episode: 0, document: 0, person: 0, promise: 0 }
        if (!scopedScene) return out
        ;(scopedScene.planets || []).forEach(function (p) { if (out[p.kind] !== undefined) out[p.kind] += 1 })
        ;(scopedScene.core || []).forEach(function (p) { if (out[p.kind] !== undefined) out[p.kind] += 1 })
        out.promise = pendingPromises(scopedScene).length
        return out
      })()
      var viewLabel = radar ? 'mood' : mode

      function headNav(label, id) {
        var on = id === 'mood' ? !!radar : !radar
        return h('button', {
          key: id, type: 'button', className: on ? 'm-nav-link is-on' : 'm-nav-link', 'aria-current': on ? 'page' : undefined,
          onClick: function () {
            if (id === 'mood') {
              if (!radar) { openAtlas('overview', 0, true); setRadar(true) }
              return
            }
            setRadar(null)
            openAtlas(id, id === 'blueprint' ? atDays : 0)
          },
        }, label)
      }

      function scopeNav(id, label) {
        return h('button', {
          key: id, type: 'button', className: scope === id ? 'm-nav-link is-on' : 'm-nav-link',
          'aria-current': scope === id ? 'page' : undefined,
          onClick: function () { switchScope(id) },
        }, label)
      }

      function kindChip(key, label, count) {
        var on = filter === key && key !== 'all'
        return h('button', {
          key: key, type: 'button', className: on ? 'm-kind is-on' : 'm-kind', 'aria-pressed': key === 'all' ? filter === 'all' : on,
          onClick: function () {
            var next = key === 'all' || on ? 'all' : key
            setSelected(null); setDetail(null); setCardClosed(true); setHud({ hoverId: null })
            setZoneOpen(null); setCoreOpen(false); setPersonOpen(false); setPromiseOpen(false)
            setRegionIndex(null); setFilter(next)
            // 人物：点一下直接摊开人名册（列表里点名字再进个人档案）。
            // 不走档案索引：索引和人物卡互斥（hasPanel），以前点了只会开索引，人物卡永远出不来。
            setArchive(next !== 'all' && next !== 'person'); setArchiveDrawer(false)
            if (next === 'person') setPersonOpen(true)
          },
        }, h('i', { className: 'm-kind-dot m-kind-' + key }), label, h('b', null, String(count)))
      }

      /** 记忆轨道的缩放：只改倍率，每帧的适配半径由 RAF 统一算，所以永远不切边 */
      function zoomOrbit(v, factor, w, h) {
        var next = clamp((orbitScaleRef.current || 1) * factor, 0.42, 3.4)
        orbitScaleRef.current = next
        if (v) v.zoom = orbitFit(w || 900, h || 600, (scopedRef.current && scopedRef.current.params && scopedRef.current.params.rOut) || 4.2) * next
        setHud({ hoverId: null, scale: next })
        return next
      }

      /** 顶栏 +/− 与键盘缩放：有鼠标位置就以鼠标为锚，否则以画布中心为锚 */
      function zoomBy(factor) {
        var canvas = canvasRef.current
        if (!canvas) return
        var w = canvas.clientWidth || 900, h = canvas.clientHeight || 600, v = viewRef.current
        if (!v.field) { zoomOrbit(v, factor, w, h); return }
        var p = pointerRef.current
        var ax = (p && p.inside && p.x > 0 && p.y > 0) ? p.x : w / 2
        var ay = (p && p.inside && p.x > 0 && p.y > 0) ? p.y : h / 2
        fieldZoomAt(v, w, h, factor, ax, ay)
        setHud({ hoverId: null, scale: v.fieldScale || 1 })
      }

      /**
       * 点岛屿＝对着这一块滚一下滚轮：几帧内平滑推近，把区域中心挪到卡片左边的空处。
       * 只改相机（fieldScale/fieldX/fieldY），不碰数据、不碰选中与筛选。
       */
      function flyToIsland(isl, opts) {
        if (!isl) return
        var canvas = canvasRef.current
        var v = viewRef.current
        var w = canvas ? (canvas.clientWidth || 900) : 900
        var h = canvas ? (canvas.clientHeight || 600) : 600
        if (!v.field) return
        var options = opts || {}
        // 已经放得比这更近就不再拉远，只把这块挪到眼前
        var zoomTo = Math.max(v.fieldScale || 1, options.scale || 1.84)
        // 区域卡压右边：落点往左让开，窄屏就落在中间偏上
        var narrow = w < 760 || (canvas && canvas.clientWidth && canvas.clientWidth < 760)
        var anchorX = w * (narrow ? .5 : (options.anchorX || .40))
        var anchorY = h * (narrow ? .34 : (options.anchorY || .50))
        var s2 = fieldFit(w, h) * zoomTo
        var probe = { fieldScale: zoomTo, fieldX: anchorX - (w / 2 - (FIELD_W / 2) * s2) - isl.x * s2, fieldY: anchorY - (h / 2 - (FIELD_H / 2) * s2) - isl.y * s2 }
        fieldConstrain(probe, w, h)
        var from = { scale: v.fieldScale || 1, x: v.fieldX || 0, y: v.fieldY || 0 }
        var to = { scale: zoomTo, x: probe.fieldX, y: probe.fieldY }
        if (tourRef.current) cancelAnimationFrame(tourRef.current)
        tourRef.current = 0
        fieldClearMagnet(v)
        v.fieldTouched = true
        v.fieldDragging = false
        // 关掉动效就直接落位
        if (v.reduced || (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)) {
          v.fieldScale = to.scale; v.fieldX = to.x; v.fieldY = to.y
          setHud({ hoverId: null, scale: to.scale })
          return
        }
        var duration = options.duration || 420
        var start = 0
        function glide(now) {
          if (!start) start = now
          var t = Math.min(1, (now - start) / duration)
          var e = 1 - Math.pow(1 - t, 3)     // ease-out：跟滚轮一档一档推近的手感一致
          var live = viewRef.current
          live.fieldScale = from.scale + (to.scale - from.scale) * e
          live.fieldX = from.x + (to.x - from.x) * e
          live.fieldY = from.y + (to.y - from.y) * e
          if (t < 1) { tourRef.current = requestAnimationFrame(glide); return }
          tourRef.current = 0
          // 只有落位那一下需要同步读数，中间帧由画布自己按 ref 重画
          setHud({ hoverId: null, scale: live.fieldScale })
        }
        tourRef.current = requestAnimationFrame(glide)
      }

      /** 区域档案中的次级操作：沿用 184% 群心聚焦 */
      function focusRegion(isl) {
        if (!isl || !isl.count) return
        closeRegion(true)
        flyToIsland(isl, { anchorX: .48, anchorY: .49 })
        setSelected(null)
        setHud({ hoverId: null })
        setToast('展开：' + isl.name + ' · ' + isl.count + ' 条')
      }

      function resetView() {
        // 推近还没跑完就复位：先停掉动画，免得复位后被它拽回去
        if (tourRef.current) { cancelAnimationFrame(tourRef.current); tourRef.current = 0 }
        resetField(viewRef.current)
        // 记忆轨道的缩放倍率也一起归位，复位后应看到完整一圈
        orbitScaleRef.current = 1
        // 拖动过的圈也回正中，否则「复位」之后圈还偏在一边
        orbitPanRef.current = { x: 0, y: 0 }
        viewRef.current.orbitPanX = 0
        viewRef.current.orbitPanY = 0
        setSelected(null)
        setHud({ hoverId: null })
      }

      function toggleLines() {
        viewRef.current.fieldLines = !viewRef.current.fieldLines
        setHud({ hoverId: null })
      }

      /**
       * 检索轨迹开关。关掉就是「没有这一层」，不留灰线、不留占位：
       * drawField 根本不会调 drawRecallTrace。
       * 只记客户端偏好（localStorage），不进库、不同步到 QQ。
       */
      function toggleTrace() {
        var next = !traceOn || (readOnly && !classicSkin)
        setTraceOn(next)
        try { window.localStorage.setItem(TRACE_PREF, next ? '1' : '0') } catch (_) {}
        if (readOnly && !classicSkin) openAtlas('overview', 0)
        if (!next) {
          syncCoreTrace(null); setTraceHits(0)
        } else {
          setTraceStatus('loading')
          if (classicSkin) syncCoreTrace(null)
        }
        viewRef.current.recallTrace = next
        if (next) traceReplay()
        setHud({ hoverId: null })
      }

      function toggleSkin() {
        var next = !classicSkin
        try { window.localStorage.setItem(MB_SKIN_PREF, next ? 'classic' : 'original') } catch (_) {}
        skinRevisionRef.current += 1
        setClassicSkin(next)
      }

      return h('div', {
        className: 'ms-root ms-atlas' + (classicSkin ? ' mb-classic' : ''),
        ref: rootRef,
        'data-brain-skin': classicSkin ? 'classic' : 'original',
        'data-brain-tone': classicSkin ? (classicDark ? 'dark' : 'light') : undefined,
        // 内联兜底：万一 <style> 注入失败，也保证这个盒子有尺寸、能看见
        style: full
          ? { position: 'fixed', inset: 0, width: '100%', height: '100%', minHeight: 0, margin: 0, overflow: 'hidden', background: classicSkin ? 'var(--mb-paper)' : '#e8ece9', zIndex: 10000 }
          : overlay
          ? { position: 'fixed', left: overlay.left, top: overlay.top, right: overlay.right, bottom: overlay.bottom, width: 'auto', height: 'auto', minHeight: '0px', overflow: 'hidden', background: classicSkin ? 'var(--mb-paper)' : '#e8ece9', zIndex: 5 }
          : { position: 'relative', width: '100%', height: '100%', overflow: 'hidden', background: classicSkin ? 'var(--mb-paper)' : '#e8ece9', marginTop: '0px' },
        'data-ms-build': BUILD,
        'data-ms-mode': overlay ? 'overlay' : 'flow',
        'data-ms-full': full ? '1' : '0',
        'data-atlas-mode': viewLabel,
        'data-atlas-layout': hasPanel ? 'record' : 'rail',
      },
        h('header', { className: 'field-head' },
          h('button', { type:'button', className: 'identity', title:mcText('atlasBack'), 'aria-label':mcText('atlasBack'), onClick:props.backToAtlas, style:{cursor:'pointer',background:'none',border:0,padding:0,color:'inherit'} },
            h('svg', { viewBox: '0 0 36 36', 'aria-hidden': true },
              h('circle', { cx: 18, cy: 18, r: 10 }),
              h('ellipse', { cx: 18, cy: 18, rx: 16, ry: 6, transform: 'rotate(-35 18 18)' }),
              h('path', { d: 'M18 14v8m-4-4h8' })),
            h('span', null, h('strong', null, '‹ '+mcText('atlasTitle')), h('small', null, 'RETURN'))),
          h('nav', { className: 'm-nav scope-nav', 'aria-label': '记忆归属' }, scopeNav('self', scopeName)),
          h('div', { className: 'head-tools' },
            h('span', { className: 'specimen' }, readOnly ? '只读模拟' : '实时数据'),
            h('button', { type: 'button', className: 'm-skin-btn', 'aria-pressed': classicSkin ? 'true' : 'false',
              onClick: toggleSkin, title: classicSkin ? '切换为原版外观；保留当前数据、视图和设置' : '切换为经典·记忆测绘外观；保留当前数据、视图和设置' },
              classicSkin ? '切换原版' : '经典·记忆测绘'),
            // 情绪屏没有地图，构造线和复位在这里点了也不会有任何画面变化，直接不出
            radar ? null : h('button', {
              type: 'button', className: 'm-tool-btn mb-keep', 'aria-pressed': readOnly ? 'true' : 'false',
              onClick: function () { openAtlas(readOnly ? 'overview' : 'blueprint', readOnly ? 0 : 100) },
              title: '切换到' + (readOnly ? '图谱' : '记忆轨道'),
            }, readOnly ? '返回图谱' : '记忆轨道'),
            radar ? null : h('button', {
              type: 'button', className: 'm-tool-btn mb-keep', 'aria-pressed': traceOn && (classicSkin || !readOnly) ? 'true' : 'false',
              onClick: toggleTrace,
              title: readOnly && !classicSkin ? '检索轨迹只在图谱里画，点一下切回图谱并开启' : (traceOn ? '隐藏检索轨迹' : '显示检索轨迹（每轮真实命中的记忆路径）'),
            }, '检索轨迹'),
            radar ? null : h('button', { type: 'button', className: 'm-icon-btn mb-keep', onClick: resetView, 'aria-label': '复位视图', title: '复位视图' },
              h('svg', { viewBox: '0 0 24 24', 'aria-hidden': true }, h('path', { d: 'M4 11a8 8 0 1 1 2.2 6.5M4 5v6h6' }))),
            h('nav', { className: 'm-nav view-nav', 'aria-label': '当前图谱视图' },
              headNav('图谱', 'overview'), headNav('情绪', 'mood')),
            h('button', { type: 'button', className: 'm-icon-btn m-full-btn', onClick: toggleFull, 'aria-label': full ? '取消全屏' : '全屏', title: full ? '取消全屏' : '全屏' },
              h('svg', { viewBox: '0 0 24 24', 'aria-hidden': true }, h('path', { d: full ? 'M4 9h5V4m11 5h-5V4M4 15h5v5m11-5h-5v5' : 'M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5' }))))),

        radar ? h(MoodSheet, {
          key: scope, scope: scope, displayName: scopeName,
          cursor: moodCursor, onCursor: setMoodCursor,
          hover: moodHover, onHover: setMoodHover,
        }) : h('div', { className: 'plate' },
          h('div', { className: 'grid-paper', 'aria-hidden': 'true' }),
          h('canvas', {
            className: 'ms-canvas', ref: canvasRef, role: 'img', tabIndex: 0,
            'aria-label': (readOnly ? '记忆轨道' : '记忆地形图') + (timeZoneSummary ? '：' + timeZoneSummary : '') + (readOnly ? '。' : '。点击群名或群标打开区域档案。按 Shift 加方向键选择，按回车打开。') + '拖拽平移，滚轮缩放。',
          }),
          h('div', { className: 'caption' },
            h('div', { className: 'tag' }, 'FIG. ' + (mode === 'blueprint' ? '03' : mode === 'archive' ? '02' : '01'), h('b'), mode === 'blueprint' ? (atDays ? 'ORBIT +' + atDays + ' D' : 'ORBIT FIELD') : 'MEMORY FIELD'),
            h('h1', null, readOnly ? '记忆轨道' : '记忆图谱'),
            h('p', null, scopeName + (readOnly ? ' / 只读模拟' : ' / 记忆档案'))),
          h('div', { className: 'sheet-id', 'aria-hidden': 'true' }, h('i'), '图幅 01 ', h('span', null, '/'), readOnly ? ' 轨道分布' : ' 时间与专题分布'),
          h('div', { className: 'readout', 'aria-hidden': 'true' },
            h('strong', null, String(sceneClusters).padStart(2, '0')), h('span', null, '记忆群'), h('i'),
            h('strong', null, String(sceneTotal)), h('span', null, readOnly ? '模拟记录' : '条记录')),
          h('div', { className: 'scale ink-scale', 'aria-label': '缩放' },
            h('button', { type: 'button', onClick: function () { zoomBy(1 / 1.28) }, 'aria-label': '缩小' }, '−'),
            h('output', null, Math.round((readOnly ? (orbitScaleRef.current || 1) * (atDays > 0 ? 1.28 : 1) : (viewRef.current.fieldScale || 1)) * 100) + '%'),
            h('button', { type: 'button', onClick: function () { zoomBy(1.28) }, 'aria-label': '放大' }, '+')),
          !pending && !error && scopedScene && !sceneTotal ? h('span', { className: 'plate-empty' }, '这个范围暂无记录') : null),

        h('footer', { className: radar ? 'field-foot m-foot' : 'field-foot' },
          radar ? h(React.Fragment, null,
            h('span', { className: 'foot-note' }, '灰白纸面 / 钴蓝刻线'),
            h('span', { className: 'foot-hint' }, '悬停读刻度 ', h('b', null, '·'), ' 点击锁定维度 ', h('b', null, '·'), ' 切换日期回看'),
            // 情绪屏也给抽屉入口：只叠一张档案卡，不切回图谱、不动当前归属和日期
            h('button', {
              type: 'button', className: 'm-demo', ref: pinnedButtonRef,
              'aria-expanded': archiveDrawer,
              title: archiveDrawer ? '收起档案抽屉' : '按最近的时间顺序看档案',
              onClick: function () { setArchiveDrawer(function (open) { return !open }) },
            }, '浏览档案 ', h('span', { 'aria-hidden': true }, archiveDrawer ? '⌄' : '↗')),
            h('button', {
              type: 'button', className: 'm-latest', disabled: !moodCursor,
              onClick: function () { setMoodCursor(null); setMoodHover(null) },
            }, '回到最新 ', h('span', { 'aria-hidden': true }, '↗'))) : h(React.Fragment, null,
            h('div', { className: 'kinds' },
              kindChip('all', '全部', kindCount.all),
              kindChip('episode', '对话', kindCount.episode),
              kindChip('document', '文档', kindCount.document),
              kindChip('person', '人物', kindCount.person),
              !readOnly ? kindChip('promise', '约定', kindCount.promise) : null),
            h('div', { className: 'hint' }, readOnly ? '移动探索 ' : '靠近吸附 · 点群标看档案 ', h('b', null, '·'), ' 拖拽平移 ', h('b', null, '·'), ' 滚轮缩放', h('b', null, '·'), ' 方向键微调'),
            h('div', { className: 'foot-tools' },
              // 日结 / 知识群岛 / 旧日档案：直接摆在底栏，不再塞进「工具」下拉里
              h('div', { className: 'foot-sheets', role: 'group', 'aria-label': '记忆的其他视图' },
                h('button', {
                  type: 'button', className: 'm-sheet-btn',
                  'aria-pressed': daySheet ? 'true' : 'false',
                  // 桌面「自己」：入口就是事件检索（日结在卡里是一个标签）；
                  // 「她」的视图首版不接索引，保持原来的名字和内容。
                  title: '按日期看事件索引和日结',
                  onClick: function () {
                    if (!daySheet) {
                      setArchive(false); setRegionIndex(null); setArchiveDrawer(false); setKbSheet(false); setOldSheet(false)
                      setSheetPlay(function (n) { return n + 1 })
                    }
                    setDaySheet(!daySheet)
                  },
                }, daySheet
                  ? '收起检索'
                  : '事件检索'),
                h('button', {
                  type: 'button', className: 'm-sheet-btn',
                  'aria-pressed': kbSheet ? 'true' : 'false',
                  title: '知识区：按主题找确认过的文档',
                  onClick: function () {
                    if (!kbSheet) { setArchive(false); setRegionIndex(null); setArchiveDrawer(false); setDaySheet(false); setOldSheet(false) }
                    setKbSheet(!kbSheet)
                  },
                }, kbSheet ? '收起知识区' : '知识群岛'),
                h('button', {
                  type: 'button', className: 'm-sheet-btn',
                  'aria-pressed': oldSheet ? 'true' : 'false',
                  title: '超过 130 天的旧日档案',
                  onClick: function () {
                    if (!oldSheet) { setArchive(false); setRegionIndex(null); setArchiveDrawer(false); setDaySheet(false); setKbSheet(false) }
                    setOldSheet(!oldSheet)
                  },
                }, oldSheet ? '收起旧日档案' : '旧日档案')),
              h('button', {
                type: 'button', className: 'm-demo', ref: pinnedButtonRef,
                'aria-expanded': selected ? recordOpen : archiveDrawer,
                title: selected ? (recordOpen ? '收起档案，保留固定点' : '打开固定点的档案') : (archiveDrawer ? '收起档案抽屉' : '按最近的时间顺序看档案'),
                onClick: function () {
                  // 没有固定点时开抽屉：只在当前视图上叠一张卡，不切图谱/轨道/情绪
                  if (!selected) {
                    // 原生「档案索引」和抽屉是同一块地方，不能两张卡同时压着
                    if (!archiveDrawer) { setArchive(false); setRegionIndex(null) }
                    setArchiveDrawer(!archiveDrawer)
                    return
                  }
                  setArchiveDrawer(false)
                  if (recordOpen) closeRecord(false)
                  else openRecord(selected)
                },
              }, selected ? '固定点档案 ' : '浏览档案 ', h('span', { 'aria-hidden': true }, (selected ? recordOpen : archiveDrawer) ? '⌄' : '↗')),
              h('details', { className: 'm-more', ref: toolsDetailsRef },
                h('summary', null, '工具'),
                h('div', { ref: toolsPopRef },
                  readOnly || scope !== 'self' ? null : h('button', { type: 'button', 'aria-haspopup': 'dialog', onClick: function () {
                    var menu = toolsDetailsRef.current
                    if (menu) menu.open = false
                    if (consoleLaunch.current) consoleLaunch.current('overview', menu && menu.querySelector('summary'))
                  } }, mcText('console')),
                  h('span', { className: 'm-more-label' }, '时间机器'),
                  h('div', { className: 'timetravel', 'aria-label': '时间机器' },
                    timeTravel.map(function (days) {
                      return h('button', {
                        key: days, type: 'button', className: atDays === days ? 'm-chip is-on' : 'm-chip', 'aria-pressed': atDays === days,
                        onPointerEnter: function () { setPeekDays(days) }, onPointerLeave: function () { setPeekDays(null) },
                        onFocus: function () { setPeekDays(days) }, onBlur: function () { setPeekDays(null) },
                        onClick: function () { openAtlas(days ? 'blueprint' : 'overview', days) },
                      }, days === 0 ? '现在' : '+' + days + ' 天')
                    })),
                  h('button', {
                    type: 'button', title: '切换到' + (readOnly ? '图谱' : '记忆轨道'),
                    onClick: function () { openAtlas(readOnly ? 'overview' : 'blueprint', readOnly ? 0 : 100) },
                  }, readOnly ? '返回图谱' : '记忆轨道'),
                  h('button', { type: 'button', onClick: function () { setAuto(!auto) } }, auto ? '暂停运行' : '开始运行'),
                  readOnly ? null : h('button', { type: 'button', onClick: function () { setPersonForm({ name: '', impression: '' }) } }, '＋ 人物'),
                  readOnly || scope !== 'her' ? null : h('button', { type: 'button', disabled: finishing, onClick: function () { finishDay() } }, finishing ? '正在写…' : '写下今天'),
                  h('button', { type: 'button', onClick: reloadCurrent }, '重新读盘')))))),

        classicSkin && !radar && traceOn && scope === 'self' ? h('div', { className: 'mb-trace-note', role: 'status', 'aria-live': 'polite' },
          h('i', { 'aria-hidden': true }),
          traceStatus === 'offline' ? '轨迹未连接 · 本地读数暂不可用'
            : traceStatus === 'pending' ? '正在检索记忆…'
            : traceStatus !== 'ready' ? '正在读取本轮轨迹…'
            : (traceHits ? '本轮命中 ' + traceHits + ' 条 · 已标出实际点位' : '本轮暂无命中 · 未绘制记忆点')) : null,
        !radar && !readOnly && scope === 'self' ? h(MemoryConsole, { launch: consoleLaunch, trace: traceOn && !classicSkin }) : null,
        toast ? h('div', { className: 'ms-toast' },
          h('span', { className: 'ms-toast-dot' }),
          h('span', null, toast)
        ) : null,
        !radar && pending ? h('div', { className: 'ms-state' }, h('div', { className: 'ms-spinner' }), '正在读取记忆…') : null,
        !radar && error ? h('div', { className: 'ms-state ms-state-error', role: 'status' },
          h('span', null, '读取失败：', error),
          h('button', { type: 'button', className: 'ms-btn', onClick: reloadCurrent, disabled: pending }, '重试')) : null,

        !radar && readOnly && hoverPlanet && !selected ? h('div', {
          className: 'ms-tip' + (hoverPlanet.zone === 'dust' ? ' ms-tip-dust' : ''),
          ref: tipRef,
          style: {
            position: 'absolute',
            left: 0,
            top: 0,
            zIndex: 60,
            pointerEvents: 'none',
            width: 'min(268px,calc(100% - 24px))',
            padding: '9px 11px',
            whiteSpace: 'normal',
            overflowWrap: 'anywhere',
            transform: 'translate(-9999px,-9999px)',
          },
        },
          h('div', { className: 'ms-tip-title' }, hoverPlanet.title || '（无题）'),
          h('div', { className: 'ms-tip-meta' },
            (KIND_LABEL[hoverPlanet.kind] || '记忆') + ' · ' + (LEVEL_TIP[hoverPlanet.level] || '消散') +
            ' · 保有 ' + Math.round(hoverPlanet.retention * 100) + '%'),
          h('div', { className: 'ms-tip-text' }, hoverPlanet.preview ? hoverPlanet.preview.slice(0, 150) : '（已经想不起来了）')
        ) : null,



        visibleDetail ? h(DetailCard, {
          key: detail.id + ':' + atDays + ':' + readOnly,
          invalidate: props.invalidate,
          onToast: setToast,
          node: detail,
          readOnly: readOnly,
          onPreview: function () { openAtlas('blueprint', 100) },
          pending: detailPending,
          people: peopleOf(scene),
          sessionPeers: (function () {
            function keyOf(o) {
              if (!o) return ''
              if (o.session) return o.session
              var m = /^ep:(.+):(\d+)$/.exec(o.id || '')
              return m ? m[1] : ''
            }
            var key = keyOf(detail)
            if (!key) return []
            var pool = ((scene && scene.planets) || []).concat((scene && scene.core) || [])
            var rows = []
            for (var i = 0; i < pool.length; i += 1) {
              var p = pool[i]
              if (keyOf(p) !== key || p.id === detail.id) continue
              rows.push({ id: p.id, title: p.title || '', at: p.createdAt || 0, kind: p.kind })
            }
            rows.sort(function (a, b) { return a.at - b.at })
            return rows
          })(),
          onPick: openRecord,
          nameOf: function (id) { return titleOfId(scopedScene, id) },
          onPickRelation: function (id) {
            var target = scopedScene && scopedScene.atomById.get(id)
            if (!target) return
            if (!matchFilter(target, filter)) setFilter('all')
            openRecord(id)
          },
          canOpenRelation: function (id) { return !!(scopedScene && scopedScene.atomById.has(id)) },
          onSaved: function (node, reread) {
            acceptDetail(node)
            var current = currentModeRef.current
            if (reread && !current.readOnly && current.scope === scope && current.selected === detail.id) {
              setDetailVersion(function (version) { return version + 1 })
            }
            reloadCurrent(node ? {before:detail.watchTag,after:node.watchTag} : null)
          },
          onClose: function () { closeRecord(true) },
          closeLabel: region ? '返回区域档案' : undefined,
          onKeyDown: onRecordKey,
          onTouch: function () {
            fetch(API + '/touch?scope=' + scope, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ id: detail.id, kind: 'manual' }),
            }).then(function (response) { return response.json() }).then(function (json) {
              if (json && json.ok) {
                if (json.node) acceptDetail(json.node)
                else { closeRecord(true); setCoreOpen(false); setZoneOpen(null); setPersonOpen(false); setPromiseOpen(false) }
                reloadCurrent()
              }
            }).catch(function () { setToast('调用未完成，请重试。') })
          },
          onForget: function () {
            var target = detail.id
            fetch(API + '/forget?scope=' + scope, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ id: target }),
            }).then(function (response) { return response.json() }).then(function (json) {
              if (json && json.ok) {
                var current = currentModeRef.current
                if (current.scope !== scope || current.selected !== target) return
                if (json.node) acceptDetail(json.node)
                else {
                  detailEpochRef.current += 1
                  setSelected(null); setDetail(null); setCardClosed(true)
                  setCoreOpen(false); setZoneOpen(null); setPersonOpen(false); setPromiseOpen(false)
                }
                reloadCurrent()
              } else if (json && json.error) setToast('遗忘操作未完成：' + json.error)
            }).catch(function () { setToast('遗忘操作未完成，请重试。') })
          },
        }) : null,

        region ? h('aside', {
          key: scope + ':' + region.i, ref: regionPanelRef, hidden: !regionVisible,
          className: 'ms-card ms-region-archive', 'aria-label': region.name + '档案',
          onKeyDown: function (event) {
            if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); closeRegion(true) }
          },
        },
          h('header', { className: 'ms-region-head', 'data-ink': 'head' },
            h('button', { type: 'button', className: 'ms-card-close', 'aria-label': '关闭区域档案', onClick: function () { closeRegion(true) } }, '×'),
            h('div', { className: 'ms-kicker' }, '区域档案 / ' + String(region.i + 1).padStart(2, '0')),
            h('h2', { className: 'ms-card-title' }, region.name),
            h('div', { className: 'ms-region-meta' },
              h('span', null, scopeName + ' · ' + regionItems.length + ' 条'),
              regionItems.length ? h('button', { type: 'button', className: 'ms-region-focus', onClick: function () { focusRegion(region) } }, '在地图中聚焦 ↗') : null)),
          h('div', { className: 'ms-archive-items ms-region-items', 'data-ink': 'body' }, regionItems.length ? regionItems.map(function (p) {
            return h('button', { type: 'button', className: 'ms-core-item', key: p.id, onClick: function (event) {
              regionEntryRef.current = event.currentTarget
              if (p.kind === 'promise') { setPromiseOpen(p.id); return }
              openRecord(p.id)
            } }, h('span', { className: 'ms-core-name' }, p.title || '（无题）'),
            h('small', { className: 'ms-core-date' }, (KIND_LABEL[p.kind] || '记忆') + ' / ' + fmtTime(p.createdAt)))
          }) : h('p', { className: 'ms-region-empty' }, '这个区域目前没有记忆。'))
        ) : null,

        archiveDrawer ? h(ArchiveDrawer, {
          open: true,
          invalidate: props.invalidate,
          scope: scope,
          at: readOnly ? atDays : 0,
          readOnly: readOnly,
          version: detailVersion,
          scene: scopedScene,
          items: scopedScene ? archiveItems(scopedScene, filter, readOnly) : [],
          pending: pending || !scopedScene,
          onClose: function () {
            setArchiveDrawer(false)
            if (pinnedButtonRef.current) pinnedButtonRef.current.focus({ preventScroll: true })
          },
          onReload: reloadCurrent,
          onToast: setToast,
          onHover: function (id) { setHud({ hoverId: id }) },
          onPreview: function () { setArchiveDrawer(false); openAtlas('blueprint', 100) },
        }) : null,

        daySheet ? h(EventSheet, {
          open: true, scope: scope, playToken: sheetPlay,
          onClose: function () {
            setDaySheet(false)
            if (pinnedButtonRef.current) pinnedButtonRef.current.focus({ preventScroll: true })
          },
        }) : null,

        kbSheet ? h(KnowledgeIslands, {
          // 桌面面板没有「这个会话属于哪个聊天」的信息（那是 QQ 桥接侧的绑定），
          // 这里仅传桌面范围，桥接知识由所属聊天独立访问。
          key: 'knowledge:' + scope, open: true, scope: scope, chatKey: '', desktop: true,
          onClose: function () {
            setKbSheet(false)
            if (pinnedButtonRef.current) pinnedButtonRef.current.focus({ preventScroll: true })
          },
        }) : null,

        oldSheet ? h(ArchiveSheet, {
          open: true, scope: scope,
          onToast: setToast,
          onClose: function () {
            setOldSheet(false)
            if (pinnedButtonRef.current) pinnedButtonRef.current.focus({ preventScroll: true })
          },
        }) : null,

        !visibleDetail && (recordOpen || indexOpen) ? h('aside', { className: 'ms-card ms-archive-list', 'aria-label': '记忆档案', onKeyDown: recordOpen ? onRecordKey : undefined },
          h('button', { type: 'button', className: 'ms-card-close', ref: region && recordOpen ? regionLoadingRef : undefined, 'data-ink': 'head', 'aria-label': region && recordOpen ? '返回区域档案' : '关闭档案', onClick: function () { if (recordOpen) closeRecord(true); else openAtlas('overview', 0) } }, region && recordOpen ? '‹' : '×'),
          h('div', { className: 'ms-kicker', 'data-ink': 'head' }, 'PLATE / 02'),
          h('h2', { className: 'ms-card-title', 'data-ink': 'head' }, '记忆档案'),
          recordOpen ? h('p', { role: 'status', 'data-ink': 'body' }, detailError || '正在读取档案…') :
            h('div', { className: 'ms-archive-items', 'data-ink': 'body' }, indexItems.length ? indexItems.map(function (p) {
              return h('button', { type: 'button', className: 'ms-core-item', key: p.id,
                onFocus: function () { setHud({ hoverId: p.id }) }, onBlur: function () { setHud({ hoverId: null }) },
                onPointerEnter: function () { setHud({ hoverId: p.id }) }, onPointerLeave: function () { setHud({ hoverId: null }) },
                onClick: function () {
                  if (p.kind === 'promise') { setPromiseOpen(true); return }
                  openRecord(p.id); setHud({ hoverId: null })
                },
              }, h('span', { className: 'ms-core-name' }, p.title || '（无题）'),
              h('small', { className: 'ms-core-date' }, (KIND_LABEL[p.kind] || '记忆') + ' / ' + fmtTime(p.createdAt)))
            }) : h('p', null, pending ? '正在读取…' : '这个范围暂无档案。'))
        ) : null,
        !readOnly && promiseOpen ? h(PromisePanel, {
          promises: ((scopedScene && scopedScene.promises) || []).filter(function (item) { return promiseOpen === true || item.id === promiseOpen }),
          selectedOnly: typeof promiseOpen === 'string',
          scope: scope, displayName: scopeName,
          onClose: function () { setPromiseOpen(false) },
          onRefresh: reloadCurrent,
          onToast: function (text) { setToast(text) },
        }) : null,

        personOpen && !hasPanel && !personForm && !writeForm ? h(PersonPanel, {
          people: ((scopedScene && scopedScene.core) || []).filter(function (item) { return item.kind === 'person' }),
          onClose: function () { setPersonOpen(false) },
          onPick: function (id) { setPersonOpen(false); openRecord(id) },
        }) : null,

        !readOnly && coreOpen && !hasPanel && !personForm && !writeForm ? h(CorePanel, {
          core: (scopedScene && scopedScene.core) || [],
          tab: coreTab,
          onClose: function () { setCoreOpen(false) },
          onPick: openRecord,
          onWrite: function (kind) { setWriteForm({ kind: kind, title: '', text: '' }) },
        }) : null,

        zoneOpen && !hasPanel && !personForm && !writeForm && !coreOpen ? (function () {
          var pool = ((scopedScene && scopedScene.planets) || []).concat((scopedScene && scopedScene.core) || [])
          var items
          if (zoneOpen === 'sea') {
            var now = scopedScene ? scopedScene.now : Date.now()
            items = pool.filter(function (item) {
              var at = Number(item.lastUsedAt || item.createdAt || 0)
              return at > 0 && now - at <= SEA_WINDOW_MS
            })
          } else {
            items = pool.filter(function (item) { return item.zone === zoneOpen })
          }
          return h(ZonePanel, {
            zone: zoneOpen,
            items: items,
            onClose: function () { setZoneOpen(null) },
            onPick: function (id) { setZoneOpen(null); openRecord(id) },
          })
        })() : null,

        writeForm ? h('div', { className: 'ms-modal-mask', onClick: function () { setWriteForm(null) } },
          h('div', { className: 'ms-modal', onClick: function (event) { event.stopPropagation() } },
            h('h3', { 'data-ink': 'head' }, writeForm.kind === 'memory' ? '写一条记忆' : '写今天的日记'),
            writeForm.kind === 'memory' ? h('label', { className: 'ms-field', 'data-ink': 'body' },
              h('span', null, '标题'),
              h('input', {
                className: 'ms-input',
                placeholder: '比如：她说过的偏好',
                value: writeForm.title,
                onChange: function (event) { setWriteForm({ ...writeForm, title: event.target.value }) },
              })
            ) : null,
            h('label', { className: 'ms-field', 'data-ink': 'body' },
              h('span', null, writeForm.kind === 'memory' ? '内容' : '今天'),
              h('textarea', {
                className: 'ms-input ms-textarea',
                rows: 6,
                placeholder: writeForm.kind === 'memory' ? '要记住的事…' : '今天发生了什么，想记下来的…',
                value: writeForm.text,
                onChange: function (event) { setWriteForm({ ...writeForm, text: event.target.value }) },
              })
            ),
            h('div', { className: 'ms-card-actions', 'data-ink': 'foot' },
              h('button', {
                type: 'button',
                className: 'ms-btn ms-btn-primary',
                onClick: function () {
                  var form = writeForm
                  var path = form.kind === 'memory' ? '/memory' : '/diary'
                  var body = form.kind === 'memory'
                    ? { title: form.title, text: form.text }
                    : { text: form.text }
                  postJSON(path, body, scope).then(function (json) {
                    if (json && json.ok) {
                      setWriteForm(null)
                      if (!currentModeRef.current.readOnly && currentModeRef.current.scope === scope) setCoreOpen(true)
                      reloadCurrent()
                    }
                  })
                },
              }, '存下来'),
              h('button', { type: 'button', className: 'ms-btn', onClick: function () { setWriteForm(null) } }, '取消')
            )
          )
        ) : null,

        personForm ? h('div', { className: 'ms-modal-mask', onClick: function () { setPersonForm(null) } },
          h('div', { className: 'ms-modal', onClick: function (event) { event.stopPropagation() } },
            h('h3', { 'data-ink': 'head' }, '新的人物'),
            h('label', { className: 'ms-field', 'data-ink': 'body' },
              h('span', null, '名字'),
              h('input', {
                className: 'ms-input',
                placeholder: '比如：小满',
                value: personForm.name,
                onChange: function (event) { setPersonForm({ ...personForm, name: event.target.value }) },
              })
            ),
            h('label', { className: 'ms-field', 'data-ink': 'body' },
              h('span', null, '印象'),
              h('textarea', {
                className: 'ms-input ms-textarea',
                rows: 4,
                placeholder: '他/她是个什么样的人，我喜欢或不喜欢什么…',
                value: personForm.impression,
                onChange: function (event) { setPersonForm({ ...personForm, impression: event.target.value }) },
              })
            ),
            h('div', { className: 'ms-card-actions', 'data-ink': 'foot' },
              h('button', {
                type: 'button',
                className: 'ms-btn ms-btn-primary',
                onClick: function () {
                  var form = personForm
                  postJSON('/person', { name: form.name, impression: form.impression }, scope).then(function (json) {
                    if (!json || !json.ok) { setToast('没能建立人物，请检查名字后重试。'); return }
                    setPersonForm(null)
                    if (!currentModeRef.current.readOnly && currentModeRef.current.scope === scope && json.node) {
                      setFilter('person'); openRecord(json.node.id)
                    }
                    reloadCurrent()
                  }).catch(function () { setToast('没能建立人物，请重试。') })
                },
              }, '建立'),
              h('button', { type: 'button', className: 'ms-btn', onClick: function () { setPersonForm(null) } }, '取消')
            )
          )
        ) : null
      )
    }

    function ring(label, desc, color, onClick, active, onGuide) {
      var cls = 'ms-legend-row' + (active ? ' is-on' : '') + (onClick ? ' is-clickable' : '')
      return h('li', {
        key: label,
        className: cls,
        role: onClick ? 'button' : undefined,
        tabIndex: onClick ? 0 : undefined,
        'aria-pressed': onClick ? Boolean(active) : undefined,
        title: desc,
        onPointerEnter: function () { if (onGuide) onGuide(true) },
        onPointerLeave: function () { if (onGuide) onGuide(false) },
        onFocus: function () { if (onGuide) onGuide(true) },
        onBlur: function () { if (onGuide) onGuide(false) },
        onClick: onClick,
        onKeyDown: onClick ? function (event) {
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onClick() }
        } : undefined,
      },
        h('i', { className: 'ms-ring-dot', style: { background: color, boxShadow: '0 0 10px ' + color } }),
        h('span', null, h('b', null, label), h('em', null, desc))
      )
    }

    /** 可以连关系的那群人：手动建的人物 + 人格 */
    function peopleOf(scene) {
      if (!scene) return []
      var list = []
      for (var i = 0; i < scene.planets.length; i += 1) {
        var planet = scene.planets[i]
        if (planet.kind === 'person') list.push({ id: planet.id, title: planet.title || planet.id })
      }
      var personas = scene.personas || []
      for (var j = 0; j < personas.length; j += 1) {
        list.push({ id: personas[j].id, title: personas[j].title || personas[j].id })
      }
      return list
    }

    function titleOfId(scene, id) {
      if (!scene) return id
      var atom = scene.atomById && scene.atomById.get(id)
      if (atom) return atom.title || id
      for (var i = 0; i < scene.planets.length; i += 1) {
        if (scene.planets[i].id === id) return scene.planets[i].title || id
      }
      var personas = scene.personas || []
      for (var j = 0; j < personas.length; j += 1) {
        if (personas[j].id === id) return personas[j].title || id
      }
      return id
    }

    // 真实分数与外侧名称各有自己的热区。只在重叠处沿两点中垂线截开，
    // 不把低分顶点挪走。多个零分共用圆心时按轴方向分区，名称仍各自可选。
    function moodTargets(values, coord, paper) {
      var sites = values.map(function (v, i) { return v === null ? null : coord(i, v / 100) })
        .concat(values.map(function (_, i) { return coord(i, paper ? 236 / 186 : 1.25) }))
      return sites.map(function (p, i) {
        if (!p) return null
        var dx = i < values.length ? 16 : paper ? 43 : 37, dy = i < values.length ? 16 : paper ? 32 : 22
        var poly = [[-dx,-dy],[dx,-dy],[dx,dy],[-dx,dy]]
        sites.forEach(function (q, j) {
          if (!q || j === i || !poly.length) return
          var x = q[0] - p[0], y = q[1] - p[1], limit = (x*x + y*y) / 2
          if (limit === 0) {
            var u = coord(i, 1), v = coord(j, 1)
            x = v[0] - u[0]; y = v[1] - u[1]
          }
          if (Math.abs(x)*dx + Math.abs(y)*dy <= limit) return
          var cut = []
          poly.forEach(function (b, k) {
            var a = poly[(k + poly.length - 1) % poly.length]
            var da = a[0]*x + a[1]*y - limit, db = b[0]*x + b[1]*y - limit
            if ((da <= 0) !== (db <= 0)) {
              var t = da / (da - db)
              cut.push([a[0] + t*(b[0]-a[0]), a[1] + t*(b[1]-a[1])])
            }
            if (db <= 0) cut.push(b)
          })
          poly = cut
        })
        return poly.map(function (a) { return [a[0] + p[0], a[1] + p[1]] })
      })
    }

    function MoodSheet(props) {
      var [data, setData] = useState(null), [error, setError] = useState(false), [retry, setRetry] = useState(0)
      var [locked, setLocked] = useState(8)
      // 每一维的「这一维有什么用」默认收着，点这一行才展开。
      var [openDim, setOpenDim] = useState(null)
      // cursor/hover 由父级 MemoryStarBody 持有：底栏的「回到最新」和表格左键选择、
      // 维度悬停是同一份状态，不再各存一套。
      var hover = props.hover === undefined ? null : props.hover
      var setHover = props.onHover || function () {}
      var cursor = props.cursor === undefined ? null : props.cursor
      var setCursor = props.onCursor || function () {}
      var dimNoteRef = useRef(null)
      useEffect(function () {
        if (!openDim || !dimNoteRef.current || typeof dimNoteRef.current.scrollIntoView !== 'function') return
        // 只把展开的说明滚到最近可见处，不调用 focus，键盘焦点留在触发控件上。
        dimNoteRef.current.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      }, [openDim])
      useEffect(function () {
        var controller = new AbortController()
        var alive = true
        setError(false); setData(null)
        // 请求和响应解析都受同一次超时约束；超时或失败后保留重试按钮，不写入半截数据。
        timedAtlasRead(controller.signal, async function (signal) {
          var response = await fetch(API + '/heart/history?scope=' + props.scope + '&days=7', { signal: signal })
          if (!response.ok) throw new Error('history')
          return response.json()
        }, 15000).then(function (json) {
          if (!alive || controller.signal.aborted) return
          if (json && json.ok && json.scope === props.scope) setData(json)
          else setError(true)
        }).catch(function () {
          if (alive && !controller.signal.aborted) setError(true)
        })
        return function () { alive = false; controller.abort() }
      }, [props.scope, retry])

      var days = [], byDay = new Map()
      var labels = { calm: '平静', wronged: '委屈', afraid: '害怕', shut: '回避' }
      function dayKey(d) { return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate() }
      function dateLabel(d) { return (d.getMonth() + 1) + '.' + d.getDate() }
      for (var i = 6; i >= 0; i -= 1) { var d0 = new Date(); d0.setDate(d0.getDate() - i); days.push({ key: dayKey(d0), label: dateLabel(d0), date: d0 }) }
      ;(data && Array.isArray(data.samples) ? data.samples : []).forEach(function (s) {
        if (!s || !s.drives || !Number.isFinite(s.at)) return
        var k = dayKey(new Date(s.at))
        if (!byDay.has(k) || s.at > byDay.get(k).at) byDay.set(k, s)
      })
      var current = data && data.current
      if (current && current.drives && Number.isFinite(current.at)) {
        var cd = dayKey(new Date(current.at)), prev = byDay.get(cd)
        if (!prev || current.at >= prev.at) byDay.set(cd, current)
      }
      var latest = null
      for (var dIdx = days.length - 1; dIdx >= 0; dIdx -= 1) { if (byDay.has(days[dIdx].key)) { latest = days[dIdx]; break } }
      var selected = days.some(function (day) { return day.key === cursor }) ? cursor : (latest && latest.key)
      var selectedDay = null
      for (var sIdx = 0; sIdx < days.length; sIdx += 1) { if (days[sIdx].key === selected) selectedDay = days[sIdx] }
      var sample = byDay.get(selected) || null
      var drives = (sample && sample.drives) || null
      // 后端按滚动 7×24h 取历史，这里按七个本地自然日分格；窗口外的合法记录会被分格丢掉。
      // 与其让页面看起来像「从来没记录过」，不如把最近一次的真实时间说出来。
      var allAt = []
      ;(data && Array.isArray(data.samples) ? data.samples : []).forEach(function (s) {
        if (s && Number.isFinite(s.at)) allAt.push(s.at)
      })
      if (current && Number.isFinite(current.at)) allAt.push(current.at)
      var newestAt = allAt.length ? Math.max.apply(null, allAt) : null
      var windowStart = new Date()
      windowStart.setHours(0, 0, 0, 0)
      windowStart.setDate(windowStart.getDate() - 6)
      var outOfWindow = !!data && !error && !sample && newestAt !== null && newestAt < windowStart.getTime()
      var noRecord = !!data && !error && newestAt === null
      var active = hover === null ? locked : hover
      function toggleDim(i) {
        var key = RADAR_AXES[i][0]
        setLocked(i); setOpenDim(openDim === key ? null : key)
      }
      function toggleFromKey(i, event) {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggleDim(i) }
      }
      function value(obj, i) {
        var raw = obj && obj[RADAR_AXES[i][0]]
        return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw <= 100 ? Math.round(raw) : null
      }
      function coord(i, r) { var a = 2 * Math.PI * i / 9 - Math.PI / 2; return [270 + 132 * r * Math.cos(a), 175 + 132 * r * Math.sin(a)] }
      function pair(p) { return p[0].toFixed(1) + ',' + p[1].toFixed(1) }
      function poly(r) { return RADAR_AXES.map(function (_, i) { return pair(coord(i, r)) }).join(' ') }
      function inkRing(cx, cy, r, phase, opacity, width, key) {
        var pts = []
        for (var j = 0; j <= 65; j += 1) {
          var t = j / 65 * (2 * Math.PI + .15), s = r + .85 * Math.sin(4 * t + phase) + .4 * Math.cos(7 * t)
          pts.push([cx + s * Math.cos(t + phase), cy + s * Math.sin(t + phase)])
        }
        return h('path', { key: key, d: pts.map(function (p, k) { return (k ? 'L' : 'M') + pair(p) }).join(''), fill: 'none', stroke: 'var(--blue)', opacity: opacity, strokeWidth: width, strokeLinejoin: 'round' })
      }

      var chart = []
      chart.push(inkRing(270, 175, 145, .27, .43, 1.45, 'ink1'))
      chart.push(inkRing(272, 176, 149, .82, .19, 1.2, 'ink2'))
      chart.push(h('circle', { key: 'halo', cx: 270, cy: 175, r: 156, fill: 'none', stroke: 'var(--blue)', opacity: .30, strokeDasharray: '1 5' }))
      ;[.25, .5, .75, 1].forEach(function (r) {
        chart.push(h('polygon', { key: 'ring' + r, points: poly(r), fill: 'none', stroke: 'var(--blue)', opacity: r === 1 ? .43 : .23, strokeWidth: 1 }))
        chart.push(h('text', { key: 'ringtxt' + r, x: 283, y: 175 - 132 * r + 8, fill: 'var(--muted)', fontSize: 12, textAnchor: 'start', fontFamily: 'var(--mono)' }, String(r * 100)))
      })
      RADAR_AXES.forEach(function (axis, i) {
        var ex = coord(i, 1.1), lb = coord(i, 1.25)
        chart.push(h('line', { key: 'axis' + i, x1: 270, y1: 175, x2: ex[0], y2: ex[1], stroke: 'var(--blue)', opacity: .28, strokeDasharray: '2 4', strokeWidth: 1 }))
        chart.push(h('text', {
          key: 'axl' + i, x: lb[0], y: lb[1], fill: 'var(--blue-deep)', fontSize: 14, fontWeight: i === active ? 700 : 600,
          textAnchor: 'middle', dominantBaseline: 'middle', fontFamily: 'var(--sans)',
        }, axis[1]))
      })
      var values = RADAR_AXES.map(function (_, i) { return value(drives, i) })
      var targets = moodTargets(values, coord)
      function targetShape(i) {
        return targets[i] ? h('polygon', { points: targets[i].map(pair).join(' '), fill: 'transparent', pointerEvents: 'all' }) : null
      }
      if (values.every(function (v) { return v !== null })) {
        var outline = values.map(function (v, i) { return pair(coord(i, v / 100)) }).join(' ')
        chart.push(h('polygon', { key: 'shape', points: outline, fill: 'var(--blue)', fillOpacity: .10, stroke: 'var(--blue)', strokeWidth: 1.8, strokeLinejoin: 'round' }))
        chart.push(h('polygon', { key: 'shapeDots', points: outline, fill: 'url(#m-dots)', stroke: 'none', color: 'var(--blue)' }))
      }
      var ax = coord(active, 1.1)
      chart.push(h('line', { key: 'leader0', x1: 270, y1: 175, x2: ax[0], y2: ax[1], stroke: 'var(--blue)', opacity: .7, strokeDasharray: '3 3', strokeWidth: 1 }))
      var av = value(drives, active)
      var avp = av === null ? null : coord(active, av / 100)
      var right = avp && avp[0] > 300 ? -1 : 1
      var anchor = right === 1 ? 'start' : 'end'
      var off = avp && avp[1] < 115 ? 22 : -22
      if (avp) {
        var sites = values.map(function (v,i) { return v === null ? null : coord(i, v / 100) })
          .concat(values.map(function (_,i) { return coord(i, 1.25) })).filter(Boolean)
        var side = [[right,off],[right,-off],[-right,off],[-right,-off]].find(function (p) {
          var x = avp[0] + p[0]*60, y = avp[1] + p[1] - 15
          return y > 14 && y < 350 && sites.every(function (v) { return Math.abs(x-v[0]) > 32 || Math.abs(y-v[1]) > 23 })
        })
        if (side) { right = side[0]; off = side[1]; anchor = right === 1 ? 'start' : 'end' }
        chart.push(h('path', {
          key: 'leader1',
          d: 'M' + (avp[0] + right * 14) + ' ' + avp[1] + 'h' + (right * 26) + 'l' + (right * 27) + ' ' + off,
          fill: 'none', stroke: 'var(--blue)', opacity: .78, strokeWidth: 1,
        }))
      }
      RADAR_AXES.forEach(function (axis, i) {
        var v = value(drives, i)
        var open = openDim === axis[0]
        var label = axis[1] + (v === null ? ' 无记录' : ' ' + v + ' 分') + '，查看这项的作用'
        chart.push(h('g', {
          key: 'hit' + i, className: 'm-axis-hit' + (locked === i ? ' is-on' : ''),
          role: 'button', tabIndex: 0, 'aria-pressed': locked === i, 'aria-expanded': open,
          'aria-controls': open ? 'm-dim-note-' + axis[0] : undefined, 'aria-label': label, title: '查看这项的作用',
          onPointerEnter: function () { setHover(i) },
          onFocus: function () { setHover(i) }, onBlur: function () { setHover(null) },
          onClick: function () { toggleDim(i) },
          onKeyDown: function (event) { toggleFromKey(i, event) },
        },
          targetShape(i), targetShape(i + values.length)))
      })
      if (avp) {
        var leadOpen = openDim === RADAR_AXES[active][0]
        chart.push(h('text', {
          key: 'leadtxt', className: 'm-lead-score', x: avp[0] + right * 43, y: avp[1] + off - 9, fill: 'var(--blue-deep)', fontSize: 18, fontWeight: 700,
          fontFamily: 'var(--mono)', textAnchor: anchor, stroke: 'var(--paper)', strokeWidth: 4, paintOrder: 'stroke',
          role: 'button', tabIndex: 0, focusable: 'true', 'aria-pressed': locked === active, 'aria-expanded': leadOpen,
          'aria-controls': leadOpen ? 'm-dim-note-' + RADAR_AXES[active][0] : undefined,
          'aria-label': RADAR_AXES[active][1] + ' ' + av + ' 分，查看这项的作用', title: '查看这项的作用',
          onPointerEnter: function () { setHover(active) },
          onFocus: function () { setHover(active) }, onBlur: function () { setHover(null) },
          onClick: function () { toggleDim(active) },
          onKeyDown: function (event) { toggleFromKey(active, event) },
        }, String(av)))
      }
      ;[[41, 30, 22, 15], [499, 30, -22, 15], [41, 324, 22, -15], [499, 324, -22, -15]].forEach(function (c, i) {
        chart.push(h('path', { key: 'tick' + i, d: 'M' + c[0] + ' ' + c[1] + 'h' + c[2] + 'M' + c[0] + ' ' + c[1] + 'v' + c[3], fill: 'none', stroke: 'var(--blue-deep)', opacity: .55, strokeWidth: 1 }))
      })
      chart.push(h('text', { key: 'a09', x: 57, y: 58, fill: 'var(--muted)', fontSize: 12, textAnchor: 'start', fontFamily: 'var(--mono)' }, 'A — 09'))
      chart.push(h('text', { key: 'r100', x: 489, y: 307, fill: 'var(--muted)', fontSize: 12, textAnchor: 'end', fontFamily: 'var(--mono)' }, '0—100'))

      var trendValues = days.map(function (day) {
        var row = byDay.get(day.key)
        return value(row && row.drives, active)
      })
      var dayIndex = days.findIndex(function (day) { return day.key === selected })
      function trendX(index) { return (index + .5) * 600 / 7 }
      function trendY(score) { return 42 - score * .36 }
      var trendSvgs = [0, 50, 100].map(function (score) {
        var y = trendY(score)
        return h('line', { key: 'guide' + score, x1: 0, y1: y, x2: 600, y2: y, stroke: 'var(--blue)', opacity: score === 0 ? .25 : .14, vectorEffect: 'non-scaling-stroke', strokeDasharray: score === 0 ? undefined : '2 4' })
      })
      if (dayIndex >= 0) trendSvgs.push(h('line', { key: 'mark', x1: trendX(dayIndex), y1: 0, x2: trendX(dayIndex), y2: 48, stroke: 'var(--blue)', opacity: .56, strokeDasharray: '3 4', vectorEffect: 'non-scaling-stroke' }))
      trendValues.forEach(function (score, i) {
        var prev = i > 0 ? trendValues[i - 1] : null
        if (score !== null && prev !== null) trendSvgs.push(h('line', { key: 'seg' + i, x1: trendX(i - 1), y1: trendY(prev), x2: trendX(i), y2: trendY(score), stroke: 'var(--blue)', strokeWidth: 1.5, vectorEffect: 'non-scaling-stroke' }))
      })

      var scopeName = props.displayName || '助手'
      var modeText = sample ? (sample.modeCn || labels[sample.mode] || '已记录') : '暂无记录'
      var stamp = sample && Number.isFinite(sample.at) ? fmtTime(sample.at) : '—'
      var range = days[0].label + '–' + days[6].label
      function pickDay(key) { setCursor(key) }

      // 笔触动画靠这个属性判断「这一屏的数据到底到了没有」，不去猜中文文案
      var moodState = error ? 'error' : !data ? 'loading' : outOfWindow || noRecord ? 'empty' : 'ready'
      return h('section', { className: 'm-sheet', 'aria-label': '情绪表格', 'data-scope': props.scope, 'data-mood-state': moodState },
        h('div', { className: 'grid-paper', 'aria-hidden': 'true' }),
        h('div', { className: 'm-heading' },
          h('div', null,
            h('div', { className: 'tag' }, 'FIG. 02', h('b'), 'MOOD FIELD'),
            h('h1', null, '情绪表格')),
          h('span', { className: 'm-owner' }, scopeName + ' / 情绪档案')),
        h('div', { className: 'm-layout' },
          h('section', { className: 'm-figure', 'aria-label': '九维情绪轮廓' },
            h('div', { className: 'm-section-tag' }, h('b', null, '01 / 九维轮廓'), h('span', null, '0 — 100')),
            h('svg', { viewBox: '0 0 540 365', role: 'group', 'aria-label': '九维情绪轮廓，可点选维度查看右侧情绪刻度表', onPointerLeave: function () { setHover(null) } },
              h('defs', null,
                h('pattern', { id: 'm-dots', width: 5, height: 5, patternUnits: 'userSpaceOnUse' },
                  h('circle', { cx: 1, cy: 1, r: .8, fill: 'currentColor', opacity: .45 }))),
              chart),
            h('div', { className: 'm-note' },
              h('span', null, String(active + 1).padStart(2, '0') + ' / ' + RADAR_AXES[active][1]),
              h('p', null, RADAR_AXES[active][2] + (av === null ? ' 这一天没有这一项的记录。' : '')))),
          h('section', { className: 'm-table-wrap', 'aria-labelledby': 'm-scale-title' },
            h('div', { className: 'm-section-tag' }, h('b', { id: 'm-scale-title' }, '02 / 情绪刻度'), h('span', null, (selectedDay ? selectedDay.label : '—') + ' / ' + stamp)),
            h('div', { className: 'm-state' },
              h('strong', { role: 'status' }, error ? '情绪记录读取失败' : !data ? '正在读取情绪记录…' : outOfWindow ? '最近记录超出七天窗口' : noRecord ? '这七天没有情绪记录' : modeText),
              error ? h('button', { type: 'button', className: 'ms-btn', onClick: function () { setRetry(retry + 1) } }, '重试') :
                h('span', null, outOfWindow ? fmtTime(newestAt) : sample ? '当天最新一条 · 非日均' : '')),
            h('div', { className: 'm-mood-basis', role: 'note' },
              h('strong', null, '读数口径'),
              h('span', null, '这里取当天可用的最后一条记录。主图谱显示当天返回样本的平均值，记录密集时会抽样。')),
            h('details', { className: 'm-mood-fine' },
              h('summary', null, '细则'),
              h('p', null, '桌面事件增量不是固定值：同类事件短时间内重复会递减；委屈和期待不按同类次数减弱，各自随心跳回落；疲惫越高新增越少。联动在心跳结算时看未取整的值，页面分数只是取整后的显示。桌面助手使用平静、委屈、害怕、回避四种基调，不按这张表里的分数逐项改变说话方式。')),
            h('table', { className: 'm-table' },
              h('thead', null, h('tr', null, h('th', { scope: 'col' }, '维度'), h('th', { scope: 'col' }, '刻度'), h('th', { scope: 'col' }, '读数'))),
              h('tbody', null, RADAR_AXES.map(function (axis, i) {
                var v = value(drives, i)
                var engineNote = MOOD_FIELD_NOTE[axis[0]] || { link: '', desktop: '' }
                var open = openDim === axis[0]
                var label = axis[1] + (v === null ? ' 无记录' : ' ' + v + ' 分') + '，查看这项的作用'
                return h(React.Fragment, { key: axis[0] },
                  h('tr', {
                    className: (i === active ? 'on ' : '') + (open ? 'is-open' : '') || undefined,
                    onPointerEnter: function () { setHover(i) }, onPointerLeave: function () { setHover(null) },
                  },
                    h('th', { scope: 'row' },
                      h('button', {
                        type: 'button', 'aria-pressed': locked === i, 'aria-expanded': open,
                        'aria-controls': open ? 'm-dim-note-' + axis[0] : undefined,
                        title: '查看这项的作用',
                        onFocus: function () { setHover(i) }, onBlur: function () { setHover(null) },
                        onClick: function () { toggleDim(i) },
                        'aria-label': label,
                      }, h('span', null, String(i + 1).padStart(2, '0')), axis[1],
                      h('i', { className: 'm-dim-plus', 'aria-hidden': 'true' }, open ? '−' : '+'))),
                    h('td', null, v === null ? null : h('span', { className: 'm-track', 'aria-hidden': 'true' }, h('i', { style: { '--value': v + '%', width: v + '%' } }))),
                    h('td', null, h('button', {
                      type: 'button', className: 'm-score',
                      'aria-pressed': locked === i, 'aria-expanded': open,
                      'aria-controls': open ? 'm-dim-note-' + axis[0] : undefined,
                      title: '查看这项的作用', 'aria-label': label,
                      onFocus: function () { setHover(i) }, onBlur: function () { setHover(null) },
                      onClick: function () { toggleDim(i) },
                    }, v === null ? '—' : String(v).padStart(2, '0')))),
                  // 用法说明：平常收在行底下不占地方，点开这一维才展开
                  open ? h('tr', { className: 'm-dim-row', ref: dimNoteRef },
                    h('td', { colSpan: 3 },
                      h('div', { className: 'm-dim-note', id: 'm-dim-note-' + axis[0] },
                        h('p', { className: 'm-dim-what' }, h('i', null, '是什么'), axis[2] || ''),
                        h('p', { className: 'm-dim-engine' }, h('i', null, '联动'), '心跳结算时看未取整的值：' + engineNote.link),
                        h('p', { className: 'm-dim-engine' }, h('i', null, '桌面'), engineNote.desktop)))) : null)
              }))))),

        h('section', { className: 'm-history', 'aria-label': '七天回看' },
          h('div', { className: 'm-section-tag' }, h('b', null, '03 / 七天回看'), h('span', null, RADAR_AXES[active][1] + ' · ' + range)),
          h('div', { className: 'm-time' },
            h('svg', { viewBox: '0 0 600 48', preserveAspectRatio: 'none', 'aria-hidden': true }, trendSvgs),
            h('div', { className: 'm-days', role: 'group', 'aria-label': '日期' },
              days.map(function (d, i) {
                var score = trendValues[i], has = byDay.has(d.key)
                var reading = score === null ? '无记录' : score + ' 分'
                return h('button', {
                  key: d.key, type: 'button', 'aria-pressed': i === dayIndex, disabled: !data || error,
                  className: score === null ? 'is-missing' : undefined,
                  onClick: function () { pickDay(d.key) },
                  title: d.label + ' · ' + RADAR_AXES[active][1] + ' ' + reading,
                  'aria-label': d.label + '，' + RADAR_AXES[active][1] + ' ' + reading,
                }, score === null ? null : h('i', { className: 'm-day-point', style: { top: trendY(score) + 'px' }, 'aria-hidden': true }),
                h('span', { className: 'm-day-date' }, d.label),
                h('span', { className: 'm-day-value', 'aria-hidden': true }, score === null ? (has ? '—' : '无记录') : String(score)))
              })))))
    }


    /** 旧版雷达弹窗（保留供回滚对照） */
    function RadarModal(props) {
      var heart = props.heart
      var which = props.which
      var mine = which === 'self'
      var label = mine ? '桌面心境' : '桥接心境'
      var mode = (heart && heart.modeCn) || '未知'
      var color = HEART_COLORS[(heart && heart.mode) || 'calm'] || '#7fe3e0'
      var liveDrives = (heart && heart.drives) || {}
      var size = 320
      var cx = size / 2
      var cy = size / 2
      var radius = 104
      var n = RADAR_AXES.length

      // —— 七天曲线：拉一次历史，进度条回看某一个时刻 ——
      var [history, setHistory] = useState(null)
      var [cursor, setCursor] = useState(null)
      useEffect(function () {
        var alive = true
        setHistory(null)
        fetch(API + '/heart/history?scope=' + which + '&days=7')
          .then(function (response) { return response.json() })
          .then(function (json) { if (alive && json && json.ok) setHistory(json.samples || []) })
          .catch(function () { if (alive) setHistory([]) })
        return function () { alive = false }
      }, [which])

      var samples = history || []
      var nowMs = Date.now()
      var startMs = nowMs - 7 * 24 * 60 * 60 * 1000
      var picked = null
      if (cursor && samples.length) {
        for (var s0 = 0; s0 < samples.length; s0 += 1) {
          if (samples[s0].at <= cursor) picked = samples[s0]
          else break
        }
        if (!picked) picked = samples[0]
      }
      var drives = picked ? (picked.drives || {}) : liveDrives
      var atTime = picked ? picked.at : nowMs
      function clock(ms) {
        var d = new Date(ms)
        var pad = function (v) { return String(v).padStart(2, '0') }
        return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
      }

      function at(index, ratio) {
        var angle = -Math.PI / 2 + (index / n) * Math.PI * 2
        return [cx + Math.cos(angle) * radius * ratio, cy + Math.sin(angle) * radius * ratio]
      }

      function ringPoints(ratio) {
        var parts = []
        for (var i = 0; i < n; i += 1) {
          var p = at(i, ratio)
          parts.push(p[0].toFixed(1) + ',' + p[1].toFixed(1))
        }
        return parts.join(' ')
      }

      var valuePoints = []
      for (var i = 0; i < n; i += 1) {
        var key = RADAR_AXES[i][0]
        var value = Math.max(0, Math.min(100, Number(drives[key]) || 0))
        var ratio = Math.max(0.06, value / 100)
        var p = at(i, ratio)
        valuePoints.push(p[0].toFixed(1) + ',' + p[1].toFixed(1))
      }

      var nodes = []
      for (var r = 1; r <= 4; r += 1) {
        nodes.push(h('polygon', {
          key: 'ring-' + r,
          points: ringPoints(r / 4),
          fill: r === 4 ? 'rgba(20,40,60,0.28)' : 'none',
          stroke: 'rgba(140,190,220,' + (r === 4 ? 0.3 : 0.16) + ')',
          strokeWidth: 1,
        }))
      }
      for (var s = 0; s < n; s += 1) {
        var end = at(s, 1)
        nodes.push(h('line', {
          key: 'spoke-' + s,
          x1: cx, y1: cy, x2: end[0].toFixed(1), y2: end[1].toFixed(1),
          stroke: 'rgba(140,190,220,0.13)',
          strokeWidth: 1,
        }))
      }
      nodes.push(h('polygon', {
        key: 'value',
        points: valuePoints.join(' '),
        fill: hexA(color, 0.22),
        stroke: hexA(color, 0.95),
        strokeWidth: 2,
        strokeLinejoin: 'round',
      }))
      for (var d = 0; d < n; d += 1) {
        var dk = RADAR_AXES[d][0]
        var dv = Math.max(0, Math.min(100, Number(drives[dk]) || 0))
        var dp = at(d, Math.max(0.06, dv / 100))
        nodes.push(h('circle', {
          key: 'dot-' + d,
          cx: dp[0].toFixed(1), cy: dp[1].toFixed(1), r: 2.6,
          fill: '#0b1220', stroke: hexA(color, 0.95), strokeWidth: 1.6,
        }))
      }
      if (props.dock) {
        for (var v0 = 0; v0 < n; v0 += 1) {
          var vk = RADAR_AXES[v0][0]
          var vv = Math.round(Math.max(0, Math.min(100, Number(drives[vk]) || 0)))
          var vp = at(v0, 1.02)
          var vAnchor = Math.abs(vp[0] - cx) < 12 ? 'middle' : (vp[0] > cx ? 'start' : 'end')
          nodes.push(h('text', {
            key: 'val-' + v0,
            x: (vp[0] + (vp[0] > cx ? 4 : vp[0] < cx ? -4 : 0)).toFixed(1),
            y: (vp[1] + 9).toFixed(1),
            fill: hexA(color, 0.95),
            fontSize: 10.5,
            fontWeight: 700,
            textAnchor: vAnchor,
            dominantBaseline: 'middle',
          }, String(vv)))
        }
      }
      for (var t = 0; t < n; t += 1) {
        var tp = at(t, 1.2)
        var anchor = Math.abs(tp[0] - cx) < 12 ? 'middle' : (tp[0] > cx ? 'start' : 'end')
        nodes.push(h('text', {
          key: 'label-' + t,
          x: tp[0].toFixed(1), y: tp[1].toFixed(1),
          fill: 'rgba(214,232,248,0.86)',
          fontSize: 11,
          textAnchor: anchor,
          dominantBaseline: 'middle',
        }, RADAR_AXES[t][1]))
      }

      var rows = []
      for (var k = 0; k < n; k += 1) {
        var kk = RADAR_AXES[k][0]
        rows.push({ key: kk, label: RADAR_AXES[k][1], value: Math.round(Number(drives[kk]) || 0) })
      }
      rows.sort(function (a, b) { return b.value - a.value })

      // 点某一维才展开「这一维高了/低了会怎样」；再点一下收起。
      // 默认全收起，雷达图那块的地方一点不占。
      var [openDim, setOpenDim] = useState(null)

      return h('div', {
        className: props.dock ? 'ms-modal-mask ms-mask-dock' : 'ms-modal-mask',
        onClick: props.dock ? null : props.onClose,
      },
        props.dock ? props.ctxCard : null,
        h('div', {
          className: props.dock ? 'ms-radar-card ms-radar-dock' : 'ms-radar-card',
          onClick: function (event) { event.stopPropagation() },
        },
          h('div', { className: 'ms-radar-head' },
            h('span', { className: 'ms-radar-title', style: { color: color } }, label),
            h('span', { className: 'ms-radar-mode' }, mode),
            props.ctxRing || null,
            h('div', { className: 'ms-radar-tabs' },
              h('button', {
                type: 'button',
                className: 'ms-tab' + (mine ? '' : ' is-on'),
                onClick: function () { props.onSwitch('her') },
              }, '桥接'),
              h('button', {
                type: 'button',
                className: 'ms-tab' + (mine ? ' is-on' : ''),
                onClick: function () { props.onSwitch('self') },
              }, '桌面')
            ),
            h('button', { type: 'button', className: 'ms-x', onClick: props.onClose }, '×')
          ),
          h('div', { className: 'ms-radar-body' },
            h('svg', { viewBox: '0 0 ' + size + ' ' + size, className: 'ms-radar-svg', width: size, height: size }, nodes),
            h('ul', { className: 'ms-radar-list', style: { '--court-color': color } },
              rows.map(function (row) {
                var note = DRIVE_NOTE[row.key]
                var open = openDim === row.key
                // 当前这一维落在哪一档：高 / 低 / 中间（中间什么都不显示）
                var band = ''
                if (note) {
                  if (note.highAt && row.value >= note.highAt) band = 'high'
                  else if (note.lowAt && row.value <= note.lowAt) band = 'low'
                }
                var text = band === 'high' ? note.high : band === 'low' ? note.low : null
                return h('li', {
                  key: 'row-' + row.key,
                  className: 'ms-radar-row' + (open ? ' is-open' : '') + (text ? ' is-live' : ''),
                  onClick: function () { setOpenDim(open ? null : row.key) },
                  title: text || (note ? '点开看这一维的用法' : ''),
                },
                  h('div', { className: 'ms-radar-line' },
                    h('span', { className: 'ms-radar-name' }, row.label),
                    h('span', { className: 'ms-radar-bar' },
                      h('i', { style: { width: Math.max(2, row.value) + '%', background: color } })
                    ),
                    h('b', null, String(row.value))
                  ),
                  open && note
                    ? h('div', { className: 'ms-radar-note-line' },
                      note.highAt ? h('p', { className: row.value >= note.highAt ? 'is-on' : '' },
                        h('i', null, '高'), note.high) : null,
                      note.lowAt ? h('p', { className: row.value <= note.lowAt ? 'is-on' : '' },
                        h('i', null, '低'), note.low) : null,
                      (note.highAt || note.lowAt) ? null : h('p', null, '这一维只影响整体的基调，不单独指挥语气。')
                    )
                    : null
                )
              })
            )
          ),
          h('div', { className: 'ms-radar-history' },
            history === null
              ? h('div', { className: 'ms-radar-empty' }, '正在读这七天的记录…')
              : samples.length < 2
                ? h('div', { className: 'ms-radar-empty' }, '这一颗心还没攒够记录，过几小时就有曲线了')
                : (function () {
                  var w = 300
                  var hh = 64
                  var span = Math.max(1, samples[samples.length - 1].at - samples[0].at)
                  function lineFor(key, max) {
                    var pts = []
                    for (var i = 0; i < samples.length; i += 1) {
                      var value = Math.max(0, Math.min(max, Number(samples[i].drives[key]) || 0))
                      var x = (samples[i].at - samples[0].at) / span * w
                      var y = hh - (value / max) * (hh - 6) - 3
                      pts.push(x.toFixed(1) + ',' + y.toFixed(1))
                    }
                    return pts.join(' ')
                  }
                  var marks = [
                    ['joy', 100, '#ffd479'],
                    ['intimacy', 100, '#ff9fc4'],
                    ['stress', 100, '#ff8f8f'],
                  ]
                  return h('div', { className: 'ms-spark' },
                    h('svg', { viewBox: '0 0 ' + w + ' ' + hh, width: w, height: hh, className: 'ms-spark-svg' },
                      marks.map(function (m) {
                        return h('polyline', {
                          key: 'line-' + m[0],
                          points: lineFor(m[0], m[1]),
                          fill: 'none',
                          stroke: hexA(m[2], 0.85),
                          strokeWidth: 1.6,
                          strokeLinejoin: 'round',
                        })
                      }),
                      cursor ? h('line', {
                        x1: ((cursor - samples[0].at) / span * w).toFixed(1),
                        y1: 0,
                        x2: ((cursor - samples[0].at) / span * w).toFixed(1),
                        y2: hh,
                        stroke: 'rgba(255,255,255,0.55)',
                        strokeWidth: 1,
                        strokeDasharray: '3 3',
                      }) : null
                    ),
                    h('div', { className: 'ms-spark-legend' },
                      marks.map(function (m) {
                        return h('span', { key: 'lg-' + m[0], style: { color: m[2] } }, m[0] === 'joy' ? '喜悦' : m[0] === 'intimacy' ? '亲密' : '压力')
                      })
                    )
                  )
                })(),
            h('div', { className: 'ms-slider-row' },
              h('span', { className: 'ms-slider-time' }, clock(atTime)),
              h('input', {
                className: 'ms-slider',
                type: 'range',
                min: String(startMs),
                max: String(nowMs),
                step: '60000',
                value: String(cursor || nowMs),
                onChange: function (event) {
                  var value = Number(event.target.value)
                  setCursor(value >= nowMs - 60000 ? null : value)
                },
              }),
              h('button', {
                type: 'button',
                className: 'ms-slider-now',
                onClick: function () { setCursor(null) },
              }, cursor ? '回到现在' : '现在')
            )
          ),
          h('p', { className: 'ms-radar-note' },
            mine
              ? '拖动进度条可以回看近七天的桌面心境。'
              : '桥接心境与桌面心境分别保存。'
          )
        )
      )
    }

    function PromisePanel(props) {
      var [form, setForm] = useState(null)
      var [busy, setBusy] = useState('')
      var items = props.promises || []
      var promiseCloseRef = useRef(null)
      useEffect(function () {
        if (props.selectedOnly && promiseCloseRef.current) promiseCloseRef.current.focus({ preventScroll: true })
      }, [props.selectedOnly])
      var mine = items.filter(function (item) { return item.scope !== 'her' })
      var hers = items.filter(function (item) { return item.scope === 'her' })

      function send(path, body) {
        setBusy(path)
        fetch(API + path + '?scope=' + props.scope, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
          .then(function (response) { return response.json() })
          .then(function (json) { if (!json || !json.ok) throw new Error((json && json.error) || '没成功'); props.onRefresh && props.onRefresh() })
          .catch(function (error) { props.onToast && props.onToast('出错了：' + String((error && error.message) || error)) })
          .then(function () { setBusy('') })
      }

      function row(item) {
        var color = item.status === 'done' ? '#7bf0d0' : item.status === 'missed' ? '#ff8f8f' : '#ffd479'
        return h('li', { key: item.id, className: 'ms-promise' },
          h('span', { className: 'ms-promise-dot', style: { background: color } }),
          h('div', { className: 'ms-promise-main' },
            h('div', { className: 'ms-promise-what' }, item.what),
            h('div', { className: 'ms-promise-meta' },
              (item.to ? '对 ' + item.to + ' · ' : ''),
              item.dueAt ? (item.status === 'pending' ? (item.daysLeft >= 0 ? item.daysLeft + ' 天后到期' : '已过期') : '原本 ' + clockText(item.dueAt)) : '没定时间',
              ' · ' + item.statusCn
            )
          ),
          item.status === 'pending'
            ? h('div', { className: 'ms-promise-ops' },
              h('button', {
                type: 'button', className: 'ms-mini', disabled: busy === '/promise/resolve',
                onClick: function () { send('/promise/resolve', { id: item.id, status: 'done' }) },
              }, '兑现'),
              h('button', {
                type: 'button', className: 'ms-mini', disabled: busy === '/promise/remove',
                onClick: function () { send('/promise/remove', { id: item.id }) },
              }, '算了')
            )
            : null
        )
      }

      function clockText(ms) {
        var d = new Date(ms)
        var pad = function (v) { return String(v).padStart(2, '0') }
        return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
      }

      function section(title, list, scope) {
        return h('div', { className: 'ms-core-section' },
          h('div', { className: 'ms-core-section-title' }, title, h('em', null, ' ' + list.length + ' 条')),
          list.length
            ? h('ul', { className: 'ms-core-list' }, list.map(row))
            : h('div', { className: 'ms-radar-empty' }, '还没有'),
          h('button', {
            type: 'button', className: 'ms-mini ms-mini-add',
            onClick: function () { setForm({ what: '', to: '', when: '', scope: scope }) },
          }, '＋ 加一条')
        )
      }

      return h('div', { className: 'ms-modal-mask', onClick: props.onClose },
        h('div', { className: 'ms-core-card', onClick: function (e) { e.stopPropagation() }, onKeyDown: function (event) {
          if (props.selectedOnly && event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); props.onClose() }
        } },
          h('div', { className: 'ms-core-head', 'data-ink': 'head' },
            h('span', { className: 'ms-core-title' }, '约定'),
            h('span', { className: 'ms-core-sub' }, props.displayName + '答应过的事'),
            h('button', { type: 'button', className: 'ms-x', ref: promiseCloseRef, 'aria-label': props.selectedOnly ? '返回区域档案' : '关闭约定', onClick: props.onClose }, props.selectedOnly ? '‹' : '×')
          ),
          h('div', { className: 'ms-core-body', 'data-ink': 'body' }, props.selectedOnly
            ? (items.length ? h('ul', { className: 'ms-core-list' }, items.map(row)) : h('p', null, '这条约定已移除。'))
            : h(React.Fragment, null,
                props.scope === 'her' ? section(props.displayName, hers, 'her') : section(props.displayName, mine, 'self'),
                h('div', { className: 'ms-radar-empty' }, '这里记录当前身份的约定。'))),
          form ? h('div', { className: 'ms-modal-mask', onClick: function () { setForm(null) } },
            h('div', { className: 'ms-modal', onClick: function (e) { e.stopPropagation() } },
              h('div', { className: 'ms-modal-title' }, '新的约定'),
              h('label', { className: 'ms-field' },
                h('span', null, '答应什么'),
                h('input', {
                  className: 'ms-input', value: form.what, autoFocus: true,
                  onChange: function (e) { setForm({ ...form, what: e.target.value }) },
                  placeholder: '例：周末陪她去吃那家火锅',
                })
              ),
              h('label', { className: 'ms-field' },
                h('span', null, '答应谁的'),
                h('input', {
                  className: 'ms-input', value: form.to,
                  onChange: function (e) { setForm({ ...form, to: e.target.value }) },
                  placeholder: '例：' + props.displayName + ' / 主人',
                })
              ),
              h('label', { className: 'ms-field' },
                h('span', null, '什么时候（可空）'),
                h('input', {
                  className: 'ms-input', type: 'datetime-local', value: form.when,
                  onChange: function (e) { setForm({ ...form, when: e.target.value }) },
                })
              ),
              h('div', { className: 'ms-modal-ops' },
                h('button', { type: 'button', className: 'ms-btn', onClick: function () { setForm(null) } }, '算了'),
                h('button', {
                  type: 'button', className: 'ms-btn ms-btn-primary',
                  onClick: function () {
                    send('/promise', {
                      what: form.what, to: form.to, scope: form.scope,
                      dueAt: form.when ? new Date(form.when).getTime() : 0,
                    })
                    setForm(null)
                  },
                }, '记下')
              )
            )
          ) : null
        )
      )
    }

    /** 人物：一个人一张档案卡，印象就是事实折叠出来的那段 */
    function PersonPanel(props) {
      var people = (props.people || []).slice().sort(function (a, b) {
        return (b.lastUsedAt || b.createdAt || 0) - (a.lastUsedAt || a.createdAt || 0)
      })
      return h('div', { className: 'ms-card ms-core ms-people' },
        h('button', { type: 'button', className: 'ms-card-close', 'data-ink': 'head', onClick: props.onClose }, '×'),
        h('h2', { className: 'ms-card-title', 'data-ink': 'head' }, '人物'),
        h('p', { className: 'ms-core-sub', 'data-ink': 'head' }, '每个人一条档案：印象是从你说过的话里折叠出来的，越用越准。'),
        h('div', { className: 'ms-core-list', 'data-ink': 'body' },
          people.length
            ? people.map(function (entry) {
              return h('button', {
                key: entry.id,
                type: 'button',
                className: 'ms-core-item',
                onClick: function () { props.onPick(entry.id) },
              },
                h('span', { className: 'ms-core-name' }, entry.title || entry.id),
                h('span', { className: 'ms-core-preview' },
                  String(entry.impression || entry.preview || '还没有印象——跟她多聊聊这个人，今晚会自己长出来').replace(/\s+/g, ' ').slice(0, 90)),
                h('span', { className: 'ms-core-date' }, fmtTouched(entry))
              )
            })
            : h('div', { className: 'ms-rel-empty' }, '还没记过谁。点右上角「＋ 人物」加一个。')
        )
      )
    }

    function CorePanel(props) {
      var core = props.core || []
      var [tab, setTab] = useState(props.tab || 'diary')
      var groups = { diary: [], memory: [], persona: [] }
      for (var i = 0; i < core.length; i += 1) {
        var item = core[i]
        var bucket = groups[item.kind]
        if (bucket) bucket.push(item)
      }
      Object.keys(groups).forEach(function (key) {
        groups[key].sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0) })
      })
      var list = groups[tab] || []

      function tabButton(key, label, count) {
        return h('button', {
          key: key,
          type: 'button',
          className: tab === key ? 'ms-tab ms-tab-on' : 'ms-tab',
          onClick: function () { setTab(key) },
        }, label, h('em', null, String(count)))
      }

      return h('div', { className: 'ms-card ms-core' },
        h('button', { type: 'button', className: 'ms-card-close', 'data-ink': 'head', onClick: props.onClose }, '×'),
        h('h2', { className: 'ms-card-title', 'data-ink': 'head' }, '人格区'),
        h('p', { className: 'ms-core-sub', 'data-ink': 'head' }, '人设、记忆、日记都住在这里。点一条看全文，或者写新的。'),
        h('div', { className: 'ms-tabs', 'data-ink': 'controls' },
          tabButton('diary', '日记', groups.diary.length),
          tabButton('memory', '记忆', groups.memory.length),
          tabButton('persona', '人格', groups.persona.length)
        ),
        h('div', { className: 'ms-core-list', 'data-ink': 'body' },
          list.length
            ? list.map(function (entry) {
              return h('button', {
                key: entry.id,
                type: 'button',
                className: 'ms-core-item',
                onClick: function () { props.onPick(entry.id) },
              },
                h('span', { className: 'ms-core-name' }, entry.title || entry.id),
                h('span', { className: 'ms-core-preview' }, String(entry.impression || entry.preview || '').replace(/\s+/g, ' ').slice(0, 64)),
                h('span', { className: 'ms-core-date' }, fmtTouched(entry))
              )
            })
            : h('div', { className: 'ms-rel-empty' }, '这里还是空的。')
        ),
        tab === 'person' ? null : h('div', { className: 'ms-card-actions', 'data-ink': 'foot' },
          h('button', {
            type: 'button',
            className: 'ms-btn ms-btn-primary',
            onClick: function () { props.onWrite(tab === 'memory' ? 'memory' : 'diary') },
          }, tab === 'memory' ? '＋ 写一条记忆' : '＋ 写日记')
        )
      )
    }

    /** 四个区各自的说法，点开哪个就说哪个的规矩 */
    var ZONE_INFO = {
      core: { title: '人格核', sub: '人设、日记、记忆住在这里，不参与漂移。' },
      sea: { title: '记忆海', sub: '最近三天的事都沉在这里：不用搜、张口就有。三天之后往下沉，进安全区。' },
      safe: { title: '安全区', sub: '还没被忘掉的部分。离恒星越近，说明越常被想起来。' },
      dissipating: { title: '消散区', sub: '满 30 天后只读摘要，满 80 天后只读关键词。自动检索不会重置时间。' },
      archive: { title: '旧日档案', sub: '满 130 天后退出主图和日常召回。打开旧日档案只能看到残影，点「恢复」才会重新开始计时。' },
      dust: { title: '遗忘灰烬', sub: '你亲手丢掉的东西：只有你能处理——拉回来，或者删掉。' },
    }

    var SEA_WINDOW_MS = 3 * 24 * 60 * 60 * 1000

    function ZonePanel(props) {
      var info = ZONE_INFO[props.zone] || ZONE_INFO.safe
      var [desc, setDesc] = useState(false)
      var at = function (entry) { return Number(entry.createdAt || entry.at || entry.lastUsedAt) || 0 }
      var items = (props.items || []).slice().sort(function (a, b) {
        return desc ? at(b) - at(a) : at(a) - at(b)
      })
      return h('div', { className: 'ms-card ms-core' },
        h('button', { type: 'button', className: 'ms-card-close', 'data-ink': 'head', onClick: props.onClose }, '×'),
        h('h2', { className: 'ms-card-title', 'data-ink': 'head' }, info.title,
          h('em', { className: 'ms-core-count' }, ' · ' + items.length + ' 条')),
        h('p', { className: 'ms-core-sub', 'data-ink': 'head' }, info.sub),
        h('button', {
          type: 'button',
          className: 'ms-order-flip',
          'data-ink': 'controls',
          onClick: function () { setDesc(!desc) },
        }, desc ? '↓ 晚 → 早' : '↑ 早 → 晚'),
        h('div', { className: 'ms-core-list', 'data-ink': 'body' },
          items.length
            ? items.map(function (entry) {
              return h('button', {
                key: entry.id,
                type: 'button',
                className: 'ms-core-item',
                onClick: function () { props.onPick(entry.id) },
              },
                h('span', { className: 'ms-core-name' }, entry.title || entry.id),
                h('span', { className: 'ms-core-preview' }, String(entry.preview || '').replace(/\s+/g, ' ').slice(0, 54)),
                h('span', { className: 'ms-core-date' }, fmtStamp(at(entry)))
              )
            })
            : h('div', { className: 'ms-rel-empty' }, '这里还是空的。')
        )
      )
    }

    function postJSON(path, body, scope) {
      return fetch(API + path + '?scope=' + scope, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body || {}),
      }).then(function (response) { return response.json() })
    }

    function DetailCard(props) {
      var node = props.node
      var [editing, setEditing] = useState(false)
      var [saving, setSaving] = useState(false)
      var [problem, setProblem] = useState('')
      var editRequest = useRef(null)
      useLayoutEffect(function () { return function () { editRequest.current?.abort(); editRequest.current=null } },[node.id])
      var [form, setForm] = useState(null)
      var [relForm, setRelForm] = useState({ to: '', label: '' })
      var bodyRef = React.useRef(null)
      var closeRef = React.useRef(null)

      // 换一条记忆就把滚回到顶上；一打开就把焦点交给关闭键，Esc 和读屏都能立刻用
      React.useEffect(function () {
        if (bodyRef.current) bodyRef.current.scrollTop = 0
      }, [node.id, editing])
      React.useEffect(function () {
        if (closeRef.current) closeRef.current.focus({ preventScroll: true })
      }, [node.id])

      var level = LEVEL_TIP[node.level] || '消散'
      var retention = Math.round((node.retention || 0) * 100)
      var body = node.level === 0 ? node.text : (node.level === 1 ? (node.gist || node.text) : node.text)
      var isPerson = node.kind === 'person'
      var original = recordSourceText(node,props.readOnly)
      var relations = node.relations || []
      var people = props.people || []

      function startEdit() {
        if (props.readOnly || node.kind==='promise' || node.scope!=='self' || node.level!==0 || !validGeneration(node.editRevision)) return
        setProblem('')
        setForm({
          revision: node.editRevision,
          title: node.title || '',
          text: node.text || '',
          impression: node.impression || '',
          importance: Number.isFinite(node.importance) ? node.importance : 0.5,
        })
        setEditing(true)
      }

      async function save() {
        if (props.readOnly || !form || saving || editRequest.current || node.kind==='promise' || node.scope!=='self' || node.level!==0) return
        if (!validGeneration(form.revision) || node.editRevision!==form.revision) return props.invalidate()
        var patch = recordChanges(node,form)
        if (!Object.keys(patch).length) return setProblem('recordUnchanged')
        var controller = editRequest.current = new AbortController()
        setSaving(true); setProblem('')
        try {
          var result = await timedAtlasRead(controller.signal,async function (signal) {
            var response = await fetch(API+'/edit?scope=self',{method:'POST',signal:signal,headers:{'content-type':'application/json'},body:JSON.stringify({
              id:node.id,expectedRevision:form.revision,...patch
            })})
            return {status:response.status,json:await response.json()}
          },12000)
          if (controller.signal.aborted) return
          var json=result.json
          if (result.status===503 && json?.error==='busy') return setProblem('recordBusy')
          if ([400,409].includes(result.status) && ['name-conflict','owner-alias','invalid'].includes(json?.error)) return setProblem('recordInvalid')
          if ([401,403,404,409].includes(result.status)) return props.invalidate()
          if (result.status!==200 || json?.ok!==true || json.node?.scope!=='self' || json.node.id!==node.id ||
              !validGeneration(json.node.editRevision) || json.node.editRevision===form.revision) return props.invalidate('recordSaveUnknown')
          setEditing(false); setForm(null); props.onToast?.(mcText('recordSaved')); props.onSaved?.(json.node)
        } catch (_) { if (!controller.signal.aborted) props.invalidate('recordSaveUnknown') }
        finally { if (editRequest.current === controller) { editRequest.current=null; setSaving(false) } }
      }

      function addRelation() {
        if (props.readOnly || !relForm.to) return
        postJSON('/relation', {
          from: node.id,
          to: relForm.to,
          kind: isPerson ? 'relationship' : 'link',
          label: relForm.label,
        }, node.scope).then(function (json) {
          if (json && json.ok) {
            setRelForm({ to: '', label: '' })
            if (props.onSaved) props.onSaved(null, true)
          }
        })
      }

      function dropRelation(rel) {
        if (props.readOnly) return
        var other = rel.from === node.id ? rel.to : rel.from
        postJSON('/relation/remove', { from: node.id, to: other }, node.scope).then(function (json) {
          if (json && json.ok && props.onSaved) props.onSaved(null, true)
        })
      }

      var field = function (label, input) {
        return h('label', { className: 'ms-field' }, h('span', null, label), input)
      }

      return h('aside', { className: 'ms-card ms-record', 'aria-label': '记忆档案', onKeyDown: props.onKeyDown },
        // 卡头常驻：只有下面的 .ms-card-body 一个滚区，正文和关系列表共用它
        h('header', { className: 'ms-record-head', 'data-ink': 'head' },
          h('span', { className: 'ms-record-id' }, '档案 / ', String(node.id || '').replace(/^[a-z]+:/, '').slice(-6).toUpperCase()),
          h('button', { type: 'button', className: 'ms-card-close', 'aria-label': props.closeLabel || '关闭档案', ref: closeRef, onClick: props.onClose }, props.closeLabel ? '‹' : '×')),
        h('div', { className: 'ms-card-kind', 'data-ink': 'controls' },
          h('span', { className: 'ms-pill', style: { borderColor: KIND_COLOR[node.kind] || '#b9cdf0', color: KIND_COLOR[node.kind] || '#b9cdf0' } },
            KIND_LABEL[node.kind] || '记忆'),
          h('span', { className: 'ms-pill ms-pill-dim' }, level),
          props.readOnly ? h('span', { className: 'ms-pill ms-pill-dim' }, '只读模拟') : null,
          node.forgotten ? h('span', { className: 'ms-pill ms-pill-dust' }, '已遗忘') : null,
          node.editedAt ? h('span', { className: 'ms-pill ms-pill-dim' }, '改过') : null
        ),

        h('div', { className: 'ms-card-body', 'data-ink': 'body', ref: bodyRef },
        editing && form ? h('fieldset', { className: 'ms-edit', disabled:saving, style:{margin:0,padding:0,border:0,minWidth:0} },
          problem ? h('p',{role:'alert',style:{color:'var(--dsw-alias-state-error-primary)'}},mcText(problem)) : null,
          original ? h('p',{className:'ms-event-note'},mcText('recordWarning')) : null,
          field('标题', h('input', {
            className: 'ms-input',
            value: form.title,
            onChange: function (event) { setForm({ ...form, title: event.target.value }) },
          })),
          field('正文', h('textarea', {
            className: 'ms-input ms-textarea',
            rows: 6,
            value: form.text,
            onChange: function (event) { setForm({ ...form, text: event.target.value }) },
          })),
          isPerson ? field('印象', h('textarea', {
            className: 'ms-input ms-textarea',
            rows: 3,
            placeholder: '我对他/她的印象…',
            value: form.impression,
            onChange: function (event) { setForm({ ...form, impression: event.target.value }) },
          })) : null,
          field('重要度 ' + Number(form.importance).toFixed(2), h('input', {
            className: 'ms-range',
            type: 'range',
            min: 0,
            max: 1,
            step: 0.05,
            value: form.importance,
            onChange: function (event) { setForm({ ...form, importance: Number(event.target.value) }) },
          })),
          h('div', { className: 'ms-card-actions' },
            h('button', { type: 'button', className: 'ms-btn ms-btn-primary', onClick: save, disabled: saving }, saving ? '保存中…' : '保存'),
            h('button', { type: 'button', className: 'ms-btn', onClick: function () { setEditing(false) } }, '取消')
          )
        ) : h('div', null,
          h('h2', { className: 'ms-card-title' }, node.title || '（无题）'),
          isPerson && node.impression ? h('div', { className: 'ms-impression' }, '印象：' + node.impression) : null,
          h('div', { className: 'ms-meter' },
            h('div', { className: 'ms-meter-fill', style: { width: retention + '%' } }),
            h('span', null, '保有 ' + retention + '%')
          ),
          h('dl', { className: 'ms-facts' },
            fact('轨道半径', 'r = ' + Number(node.radius).toFixed(2)),
            fact('调用次数', String(node.uses) + (node.spaced ? '（间隔 ' + node.spaced + '）' : '')),
            // 检索次数另算：memory_recall 只是读，不涨 uses（否则轨道半径和遗忘曲线会被查询带偏）。
            // 老宿主不下发这个字段时不显示，不能凭空说「还没被检索过」。
            (function () {
              // 优先用宿主下发的累计值；宿主还没重载时，退回这一轮 /trace 带回来的计数，
              // 至少能看见当前这条被检索了多少次，不会是空白。
              var seen = typeof node.recalls === 'number' ? node.recalls : (traceView.counts ? traceView.counts[node.id] : undefined)
              if (typeof seen !== 'number') return null
              return fact('被检索', seen ? seen + ' 次' : '还没被检索过')
            })(),
            fact('稳定期', node.stabilityDays + ' 天'),
            fact('上次调用', fmtAgo(node.idleDays)),
            fact('创建', fmtTime(node.createdAt)),
            isPerson ? (function () {
              // 宿主还没重载时不下发 impressionAt：这时别硬说「没写过印象」，
              // 退回最后改动时间，并用「改动」这个词说明它不是印象本身的更新时间。
              var at = Number(node.impressionAt) || 0
              var label = '印象更新'
              if (!at && node.impression) { at = Number(node.editedAt) || 0; label = '改动' }
              if (!at) return fact('印象更新', '还没写过印象')
              return fact(label, fmtAgo(Math.max(0, (Date.now() - at) / 86400000)) + '（' + fmtStamp(at) + '）')
            })() : null,
            fact('重要度', String(node.importance))
          ),
          node.level===0 ? h('div',{className:'ms-rel-title'},mcText(node.editedAt?'recordEdited':'recordBody')) : null,
          h('div', { className: 'ms-card-text' }, body || '（这条记忆已经只剩一点影子了）'),
          original ? h('details',null,h('summary',{style:{cursor:'pointer'}},mcText('recordOriginal')),
            h('div',{className:'ms-card-text',style:{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}},original)) : null,

          (props.sessionPeers && props.sessionPeers.length > 0) ? h('div', { className: 'ms-sess' },
            h('div', { className: 'ms-rel-title' }, '同一场会话', h('em', null, String(props.sessionPeers.length + 1) + ' 轮')),
            h('div', { className: 'ms-sess-list' },
              props.sessionPeers.slice(0, 14).map(function (peer) {
                return h('button', {
                  type: 'button',
                  className: 'ms-sess-item',
                  key: peer.id,
                  onClick: function () { if (props.onPick) props.onPick(peer.id) },
                },
                  h('span', { className: 'ms-sess-at' }, fmtTime(peer.at).slice(5)),
                  h('span', { className: 'ms-sess-t' }, (peer.title || '').slice(0, 34))
                )
              })
            )
          ) : null,

          h('div', { className: 'ms-rel' },
            h('div', { className: 'ms-rel-title' }, '关系', h('em', null, String(relations.length))),
            relations.length ? relations.map(function (rel, index) {
              var other = rel.from === node.id ? rel.to : rel.from
              var name = (props.nameOf && props.nameOf(other)) || other
              return h('div', { key: index, className: 'ms-rel-row' },
                h('span', { className: 'ms-rel-kind', style: { color: REL_COLOR[rel.kind] || '#9fb4e0' } }, rel.kind === 'mention' ? (rel.from === node.id ? '提到' : '被提到') : (rel.label || '关系')),
                props.canOpenRelation && props.canOpenRelation(other)
                  ? h('button', { type: 'button', className: 'ms-rel-name ms-rel-open', title: name, onClick: function () { props.onPickRelation(other) } }, name)
                  : h('span', { className: 'ms-rel-name' }, name),
                props.readOnly ? null : h('button', { type: 'button', className: 'ms-rel-x', 'aria-label': '移除关系', onClick: function () { dropRelation(rel) } }, '×')
              )
            }) : h('div', { className: 'ms-rel-empty' }, '还没有连上谁。'),
            !props.readOnly && people.length ? h('div', { className: 'ms-rel-form' },
              h('select', {
                className: 'ms-input ms-select',
                value: relForm.to,
                onChange: function (event) { setRelForm({ ...relForm, to: event.target.value }) },
              },
                h('option', { value: '' }, isPerson ? '和谁有关系…' : '连到…'),
                people.map(function (person) {
                  return h('option', { key: person.id, value: person.id }, person.title || person.id)
                })
              ),
              h('input', {
                className: 'ms-input',
                placeholder: isPerson ? '朋友 / 家人 / 同事…' : '标签（可空）',
                value: relForm.label,
                onChange: function (event) { setRelForm({ ...relForm, label: event.target.value }) },
              }),
              h('button', { type: 'button', className: 'ms-btn', onClick: addRelation }, '连上')
            ) : null
          ),

          node.usage && node.usage.length ? h('div', { className: 'ms-usage' },
            h('div', { className: 'ms-usage-title' }, '最近的调用'),
            node.usage.slice(0, 6).map(function (entry, index) {
              return h('div', { key: index, className: 'ms-usage-row' },
                h('span', null, fmtTime(entry.at)),
                h('em', null, entry.kind || 'recall')
              )
            })
          ) : null,

          !props.readOnly ? h('div', { className: 'ms-card-actions', 'data-ink': 'foot' },
            h('button', { type: 'button', className: 'ms-btn ms-btn-primary', onClick: props.onPreview }, '查看百日预演 →'),
            node.kind==='promise' || node.level!==0 || !validGeneration(node.editRevision) ? null : h('button', { type: 'button', className: 'ms-btn', onClick: startEdit }, '编辑'),
            h('button', { type: 'button', className: 'ms-btn ms-btn-primary', onClick: props.onTouch, title: '普通记忆从今天重新开始计时' }, '手动复习'),
            isPerson ? h('button', {
              type: 'button',
              className: 'ms-btn ms-btn-danger',
              onClick: function () {
                postJSON('/remove', { id: node.id }, node.scope).then(function (json) {
                  if (json && json.ok && props.onSaved) {
                    props.onSaved(null)
                    if (props.onClose) props.onClose()
                  }
                })
              },
            }, '删掉这个人物') : null,
            node.zone === 'core' ? null : h('button', { type: 'button', className: 'ms-btn ms-btn-danger', onClick: props.onForget }, '让它散去')
          ) : null
        )
        )
      )
    }

    function fact(label, value) {
      return h('div', { className: 'ms-fact' }, h('dt', null, label), h('dd', null, value))
    }

    /**
     * 独立档案抽屉：底栏「浏览档案」直接开，不切换图谱/轨道/情绪，
     * 也不动相机、日期、筛选，因此不会触发主视图的重新读取。
     * 列表与详情走既有只读接口（/graph 已在内存里，详情 /node），
     * 编辑 / 调用一次 / 让它散去 / 关系跳转仍复用原生 DetailCard。
     */
    function ArchiveDrawer(props) {
      var archiveEpochRef = useRef(0)
      var scope = props.scope
      var [recordId, setRecordId] = useState(null)
      var [record, setRecord] = useState(null)
      var [error, setError] = useState('')
      var [pending, setPending] = useState(false)
      // 编辑/加关系保存后要能重读一次当前这条（原生 DetailCard 的 reread 语义）
      var [reread, setReread] = useState(0)
      var listRef = useRef(null)
      var loadingRef = useRef(null)
      var focusId = useRef(null)
      var scrollTop = useRef(0)
      var closeRef = useRef(null)

      function sessionOf(node) {
        if (!node) return ''
        if (node.session) return node.session
        var id = String(node.id || '')
        if (id.indexOf('ep:') !== 0) return ''
        var cut = id.lastIndexOf(':')
        return cut > 3 ? id.slice(3, cut) : ''
      }

      function peersOf(node, scene) {
        var key = sessionOf(node)
        if (!key || !scene) return []
        var pool = (scene.planets || []).concat(scene.core || [])
        var rows = []
        for (var i = 0; i < pool.length; i += 1) {
          var item = pool[i]
          if (sessionOf(item) !== key || item.id === node.id) continue
          rows.push({ id: item.id, title: item.title || '', at: item.createdAt || 0, kind: item.kind })
        }
        rows.sort(function (a, b) { return a.at - b.at })
        return rows
      }

      useEffect(function () {
        if (props.open) return
        archiveEpochRef.current += 1
        setRecordId(null); setRecord(null); setError(''); setPending(false)
      }, [props.open])

      useEffect(function () {
        if (!recordId || !props.scene) return
        var controller = new AbortController()
        var epoch = archiveEpochRef.current
        setPending(true); setError(''); setRecord(null)
        timedAtlasRead(controller.signal,async function (signal) {
            var response=await fetch(API + '/node?scope=' + scope + '&id=' + encodeURIComponent(recordId) + (props.readOnly ? '&at=' + (props.at || 0) : ''), { signal:signal,cache:'no-store' })
            if (!response.ok) throw Error('record')
            return response.json()
          },8000)
          .then(function (json) {
            if (controller.signal.aborted || epoch !== archiveEpochRef.current) return
            var node = json && json.node
            if (!json || !json.ok || !managerAccepts(props.scene,node,recordId)) return props.invalidate()
            setRecord(node); setPending(false)
          })
          .catch(function () {
            if (!controller.signal.aborted && epoch === archiveEpochRef.current) { setRecord(null); setPending(false); props.invalidate('recordOffline') }
          })
        return function () { controller.abort() }
      }, [recordId, scope, props.readOnly, props.at, props.version, reread, props.scene])

      // 回到列表时把滚动位置与焦点还给刚才那一条；详情还在读时焦点落在返回键上
      useEffect(function () {
        if (!props.open) return
        if (recordId && !record) {
          if (loadingRef.current) loadingRef.current.focus({ preventScroll: true })
          return
        }
        if (recordId) return
        var panel = listRef.current
        if (!panel) { if (closeRef.current) closeRef.current.focus({ preventScroll: true }); return }
        panel.scrollTop = scrollTop.current
        var buttons = panel.querySelectorAll('[data-archive-record]')
        var target = null
        for (var i = 0; i < buttons.length; i += 1) {
          if (buttons[i].getAttribute('data-archive-record') === focusId.current) target = buttons[i]
        }
        ;(target || panel.querySelector('.ms-card-close') || closeRef.current).focus({ preventScroll: true })
      }, [props.open, recordId, record])

      function back() {
        archiveEpochRef.current += 1
        setRecordId(null); setRecord(null); setError(''); setPending(false)
      }
      function escape(event) {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault(); event.stopPropagation()
        if (recordId) back(); else props.onClose()
      }
      function touch() {
        fetch(API + '/touch?scope=' + scope, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: recordId, kind: 'manual' }),
        }).then(function (response) { return response.json() }).then(function (json) {
          if (json && json.ok) {
            if (json.node) setRecord(json.node)
            if (props.onReload) props.onReload()
          }
        }).catch(function () { if (props.onToast) props.onToast('调用未完成，请重试。') })
      }
      function forget() {
        fetch(API + '/forget?scope=' + scope, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: recordId }),
        }).then(function (response) { return response.json() }).then(function (json) {
          // 与原生一致：遗忘成功后拿回更新过的节点（没有就退出详情），再重读
          if (json && json.ok) {
            if (json.node) setRecord(json.node); else back()
            if (props.onReload) props.onReload()
          }
        }).catch(function () { if (props.onToast) props.onToast('遗忘操作未完成，请重试。') })
      }
      function openIn(id) {
        archiveEpochRef.current += 1
        focusId.current = id
        setRecord(null)
        setRecordId(id)
      }

      if (!props.open) return null
      if (managerAccepts(props.scene,record,recordId)) {
        return h(DetailCard, {
          key: 'archive-drawer:' + recordId + ':' + (props.at || 0),
          invalidate: props.invalidate,
          onToast: props.onToast,
          node: record,
          readOnly: !!props.readOnly,
          pending: pending,
          people: peopleOf(props.scene),
          sessionPeers: peersOf(record, props.scene),
          onPreview: function () { if (props.onPreview) props.onPreview() },
          onPick: openIn,
          nameOf: function (id) { return titleOfId(props.scene, id) },
          onPickRelation: function (id) {
            if (!props.scene || !props.scene.atomById.has(id)) return
            openIn(id)
          },
          canOpenRelation: function (id) { return !!(props.scene && props.scene.atomById.has(id)) },
          onSaved: function (node, again) {
            // Keep only the selected id until the new projection has arrived.
            if (node && node.id===recordId) {
              archiveEpochRef.current += 1; setRecord(null); setPending(true)
              props.onReload?.({before:record.watchTag,after:node.watchTag})
              return
            }
            if (again && !props.readOnly) setReread(function (n) { return n + 1 })
            else back()
            if (props.onReload) props.onReload()
          },
          onClose: back,
          closeLabel: '返回档案列表',
          onKeyDown: escape,
          onTouch: touch,
          onForget: forget,
        })
      }
      if (recordId) {
        return h('aside', {
          key: 'archive-drawer-loading', className: 'ms-card ms-archive-list', 'aria-label': '记忆档案', onKeyDown: escape,
        },
          h('button', { type: 'button', className: 'ms-card-close', ref: loadingRef, 'data-ink': 'head', 'aria-label': '返回档案列表', onClick: back }, '‹'),
          h('h2', { className: 'ms-card-title', 'data-ink': 'head' }, '记忆档案'),
          h('p', { role: 'status', 'data-ink': 'body' }, error || '正在读取档案…'))
      }
      var items = props.items || []
      return h('aside', {
        key: 'archive-drawer-index', ref: listRef, className: 'ms-card ms-archive-list', 'aria-label': '记忆档案', onKeyDown: escape,
      },
        h('button', { type: 'button', className: 'ms-card-close', ref: closeRef, 'data-ink': 'head', 'aria-label': '关闭档案', onClick: props.onClose }, '×'),
        h('div', { className: 'ms-kicker', 'data-ink': 'head' }, 'PLATE / 02'),
        h('h2', { className: 'ms-card-title', 'data-ink': 'head' }, '记忆档案'),
        h('div', { className: 'ms-archive-items', 'data-ink': 'body' }, items.length ? items.map(function (item) {
          return h('button', {
            type: 'button', className: 'ms-core-item', key: item.id, 'data-archive-record': item.id,
            onFocus: function () { if (props.onHover) props.onHover(item.id) },
            onBlur: function () { if (props.onHover) props.onHover(null) },
            onClick: function () {
              scrollTop.current = listRef.current ? listRef.current.scrollTop : 0
              openIn(item.id)
            },
          }, h('span', { className: 'ms-core-name' }, item.title || '（无题）'),
          h('small', { className: 'ms-core-date' }, (KIND_LABEL[item.kind] || '记忆') + ' / ' + fmtTime(item.createdAt)))
        }) : h('p', { role: 'status' }, props.pending ? '正在读取…' : '这个范围暂无档案。')))
    }

    /**
     * 事件/日结卡的起笔：照预览稿那一版描。
     *
     * 外框两笔交叠着合拢 → 两条分隔线 → 头部、控件、脚注各自在线走到时浮出
     * → 首屏条目再逐条沿真实轮廓勾一遍 → 整层一淡，交回静态界面。
     *
     * 不闪的关键在 CSS 而不在这里：起笔这不到一秒里卡片本来就没上色
     * （边框、背景、正文全透明），只有墨线在长，描到哪一组哪一组才出现。
     * 没有 Web Animations（老浏览器、离线冒烟环境）就整趟不描，直接静态显示。
     */
    var INK_NS = 'http://www.w3.org/2000/svg'
    // 遮罩 id 每层递进：同一页可能连着开两个窗，id 撞了会让后一个去用前一个的遮罩
    var inkMaskSeq = 0
    // 哪张卡上正跑着哪一趟起笔：小窗要落笔时，如果整窗那趟还在，就先把它好聚好散地收掉，
    // 而不是干等（以前等最多 90 帧，等于小窗口先透明一两秒再突然淡出来）。
    var inkRuns = new WeakMap()
    function inkNode(tag, attrs) {
      var node = document.createElementNS(INK_NS, tag)
      if (attrs) {
        Object.keys(attrs).forEach(function (key) {
          if (attrs[key] == null) return
          node.setAttribute(key, String(attrs[key]))
        })
      }
      return node
    }
    // 起笔态类名：卡片先不上色，等点线走到哪一组、哪一组才由 JS 淡进来。
    // 类名挂在卡片上，和 EventSheet 的 tracing 状态共用一个名字，别分两套。
    function inkClass(card, on) {
      if (!card || !card.classList) return
      if (on) card.classList.add('is-window-tracing')
      else card.classList.remove('is-window-tracing')
    }
    /**
     * 小窗（展开的内容块）在落笔前先按住不显示。
     *
     * 整窗靠 is-window-tracing 的 CSS 先隐形，小窗是后来插进 DOM 的、没有这层类名，
     * 于是会先实打实显示一两帧，再被淡入动画拽回 0——那一下就是「点开闪一下」。
     * 所以这里在 useLayoutEffect 里（首帧之前）就把它按住，等墨线走到再放。
     * 任何时候收场都必须松开，否则内容会永久停在透明。
     */
    function inkHold(node, on) {
      if (!node || !node.classList) return
      if (on) node.classList.add('ms-ink-hold')
      else node.classList.remove('ms-ink-hold')
    }
    /**
     * 页面级兜底清场：不管哪一趟起笔卡在哪一步（抛错、元素被换掉、动画没回来、
     * run 对象本身丢了），2.4 秒后把整页的起笔痕迹都收干净。
     *
     * 为什么非要有它：内容是被 CSS 先隐形的，只有 JS 才放出来。只要有一趟没收场，
     * 那扇窗就永久白着，还会把几根线留在别的窗口上面（穿模）。单趟的 guardTimer
     * 救不了「run 丢了」的情况，所以再加一道从页面层面扫的网。每次新起笔都会把
     * 计时器拨回去，不会误伤刚开的那一趟。
     */
    function sweepInk() {
      var dirty = false
      var cards = document.querySelectorAll('.is-window-tracing')
      for (var i = 0; i < cards.length; i += 1) { cards[i].classList.remove('is-window-tracing'); dirty = true }
      var holds = document.querySelectorAll('.ms-ink-hold')
      for (var j = 0; j < holds.length; j += 1) { holds[j].classList.remove('ms-ink-hold'); dirty = true }
      var rows = document.querySelectorAll('.ms-ink-row')
      for (var k = 0; k < rows.length; k += 1) { rows[k].classList.remove('ms-ink-row'); dirty = true }
      var layers = document.querySelectorAll('.ms-sheet-ink')
      for (var m = 0; m < layers.length; m += 1) {
        if (layers[m].parentNode) layers[m].parentNode.removeChild(layers[m])
        dirty = true
      }
      if (dirty) console.debug('[memory-atlas] ink sweep released leftovers')
    }
    function armSweep() {
      // 计时器挂在 window 上：这段代码可能被离线用例单独抠出去跑，不能依赖模块级变量
      if (window.__msInkSweep) clearTimeout(window.__msInkSweep)
      window.__msInkSweep = setTimeout(function () { window.__msInkSweep = 0; sweepInk() }, 2400)
    }
    function inkOff() {
      try { return !!window.matchMedia('(prefers-reduced-motion: reduce)').matches } catch (error) { return true }
    }
    function inkNow() {
      return (window.performance && performance.now) ? performance.now() : Date.now()
    }

    /**
     * 一条细实线：pathLength 归一成 1，dashoffset 1→0，线从起点一路长到终点。
     *
     * 整窗、条目轮廓、工具浮层都用这一份，别各写一套——三处的笔速和笔尖必须长得一样。
     */
    function inkLine(layer, pens, d, delay, duration, width, bright, tip) {
      var path = inkNode('path', {
        d: d, pathLength: '1', 'stroke-width': width,
        'class': 'ms-ink-line ' + (bright ? 'ms-sheet-ink-strong' : 'ms-sheet-ink-line'),
      })
      layer.appendChild(path)
      if (typeof path.animate !== 'function') return null
      var anim = path.animate([{ strokeDashoffset: '1' }, { strokeDashoffset: '0' }], {
        delay: delay, duration: duration, easing: 'cubic-bezier(.24,.55,.35,1)', fill: 'both',
      })
      if (tip === false || typeof path.getPointAtLength !== 'function') return anim
      // 笔尖：一圈淡光 + 一颗实心点，跟着线的笔头走
      var head = inkNode('g', { 'class': 'ms-sheet-ink-head' })
      head.appendChild(inkNode('circle', { 'class': 'ms-sheet-ink-halo', r: bright ? 8 : 5.5 }))
      head.appendChild(inkNode('circle', { 'class': 'ms-sheet-ink-core', r: bright ? 2.8 : 2.1 }))
      layer.appendChild(head)
      pens.push({ path: path, head: head, anim: anim, delay: delay, duration: duration })
      return anim
    }

    /**
     * 预览稿那一版的「线从笔尖处长出来」：可见的是一条**细实线**，推进靠一层看不见的遮罩。
     * 遮罩里那条白径宽度比可见线多 1.6，慢慢拉长，可见线就一直只露出遮罩盖住的那一截；
     * 可见路径本身不做 dash，所以是实线，不是点阵；长度变化只发生在遮罩，线不会「滑」。
     * 窗口走这条（细实线）；工具浮层仍走 inkLine（点线，是主人认可的原样）。
     */
    function inkSolid(layer, defs, pens, d, delay, duration, width, bright, tip, size) {
      // 点线换实线之后同样线宽会显得粗一档（点线本身留白多），统一收细四成：
      // 外框 1.85 → 1.15，条目 1.25 → 0.78，分隔线 1.1 → 0.68。
      // 只改视觉轻重，不改笔速、笔尖、缓动和时序。
      var w = Math.max(.6, Math.round(Number(width || 1) * .62 * 100) / 100)
      // 实线不用遮罩：给可见径本身 pathLength=1 + dasharray:1 1，动画它的 strokeDashoffset
      // 就是同一条「从起点长出去」的抽线，和预览稿的点线一模一样。
      //
      // 以前每条线都要再建一个 <mask> + 一条白径：同样是 22 条线，DOM 翻倍成 44 条，
      // 首帧光栅化多出 20ms+，浏览器被这一下卡住 130~190ms 才把 WAAPI 的 startTime 定下来——
      // 于是「点开之后半秒没有线」。去掉遮罩这一层，首帧就只剩真正要画的那几条。
      var path = inkNode('path', {
        d: d, pathLength: '1', 'stroke-width': w,
        'class': 'ms-ink-solid ms-ink-draw ' + (bright ? 'ms-sheet-ink-strong' : 'ms-sheet-ink-line'),
      })
      layer.appendChild(path)
      if (typeof path.animate !== 'function') return null
      var anim = path.animate([{ strokeDashoffset: '1' }, { strokeDashoffset: '0' }], {
        delay: delay, duration: duration, easing: 'cubic-bezier(.24,.55,.35,1)', fill: 'both',
      })
      if (tip === false || typeof path.getPointAtLength !== 'function') return anim
      var head = inkNode('g', { 'class': 'ms-sheet-ink-head' })
      head.appendChild(inkNode('circle', { 'class': 'ms-sheet-ink-halo', r: bright ? 8 : 5.5 }))
      head.appendChild(inkNode('circle', { 'class': 'ms-sheet-ink-core', r: bright ? 2.8 : 2.1 }))
      layer.appendChild(head)
      pens.push({ path: path, head: head, anim: anim, delay: delay, duration: duration })
      return anim
    }

    function createWindowInk(card, options) {
      var opts = options || {}
      var layer = null
      // 每次起笔都重新上一道页面级兜底：2.4 秒后还留着的痕迹一律清掉。
      armSweep()
      try {
        if (!card || !card.isConnected) return null
        if (typeof document.createElementNS !== 'function') return null
        if (typeof card.getBoundingClientRect !== 'function') return null
        try { if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return null } catch (error) { return null }
        var rect = card.getBoundingClientRect()
        if (!rect || !rect.width || !rect.height) return null
        var host = card.parentElement
        if (!host) return null

        // 图层挂在 body 上、用 fixed，坐标系就是屏幕像素，和 getBoundingClientRect 完全同一套。
        // 之前挂在卡片里：图谱能缩放平移，祖先的 transform 会把墨线再乘一次，线就穿进字里了。
        var scale = 1
        var vw = rect.width
        var vh = rect.height
        var originLeft = rect.left
        var originTop = rect.top

        layer = inkNode('svg', { 'class': 'ms-sheet-ink', 'aria-hidden': 'true' })
        layer.setAttribute('viewBox', '0 0 ' + vw + ' ' + vh)
        // 全屏：浏览器只渲染 fullscreenElement 的子树，挂在 body 上的图层会被一起藏掉，
        // 所以全屏时改挂进全屏元素里（坐标仍是 fixed，值还是屏幕像素）。
        var mount = (document.fullscreenElement && document.fullscreenElement.contains(card))
          ? document.fullscreenElement
          : (document.body || document.documentElement)
        mount.appendChild(layer)
        layer.style.position = 'fixed'
        layer.style.left = originLeft + 'px'
        layer.style.top = originTop + 'px'
        layer.style.width = vw + 'px'
        layer.style.height = vh + 'px'

        // 卡片自己可能正在播进场动画（缩放/位移/淡入）：那一刻量到的矩形只是动画起点。
        // 每帧重摆图层，连着两帧矩形不变才认为稳了。不能拿初值当参考——初值本身就是动画起点。
        var steadyRun = 0
        var lastBox = null
        // 墨线层挂在 body 上用 fixed，卡片可能在带 zoom/transform 的容器里：
        // 两边一旦不是 1:1，线就会整体放大并错位、扎进字里（看着像穿模）。
        // 先量一次自己的实际渲染位置和尺寸（这时临时摆在 0,0），反解出宿主那层
        // 变换的偏移 A 和缩放 k，再按目标矩形把图层精确摆回去，线宽也恢复到 1 个屏幕像素。
        var fit = null
        function calibrate() {
          if (typeof layer.getBoundingClientRect !== 'function') return
          layer.style.transform = ''
          layer.style.left = '0px'
          layer.style.top = '0px'
          var own = layer.getBoundingClientRect()
          if (!own || !vw) return
          var k = own.width / vw
          if (!isFinite(k) || k <= 0) k = 1
          fit = { k: k, ax: own.left, ay: own.top }
        }
        function place() {
          if (!fit) calibrate()
          if (!fit) return
          layer.style.left = ((originLeft - fit.ax) / fit.k) + 'px'
          layer.style.top = ((originTop - fit.ay) / fit.k) + 'px'
          layer.style.transformOrigin = '0 0'
          layer.style.transform = Math.abs(fit.k - 1) < .004 ? '' : 'scale(' + (1 / fit.k).toFixed(4) + ')'
        }
        function restabilize() {
          var box = card.getBoundingClientRect()
          if (!box || !box.width || !box.height) return false
          var same = !!lastBox && Math.abs(box.left - lastBox.left) < .5 && Math.abs(box.top - lastBox.top) < .5 &&
            Math.abs(box.width - lastBox.width) < .5 && Math.abs(box.height - lastBox.height) < .5
          lastBox = { left: box.left, top: box.top, width: box.width, height: box.height }
          originLeft = box.left; originTop = box.top; vw = box.width; vh = box.height
          layer.setAttribute('viewBox', '0 0 ' + vw + ' ' + vh)
          layer.style.width = vw + 'px'
          layer.style.height = vh + 'px'
          place()
          steadyRun = same ? steadyRun + 1 : 0
          return steadyRun >= 1
        }

        var pens = []
        var lates = []
        var fades = []
        var clipped = []
        var drawn = []
        var raf = 0
        var timer = 0
        var stopped = false
        var rowsDrawn = false
        var rows = []
        // 被 inkHold() 按住的小窗：收场时无论走到哪条路（正常清场/中途撤销）都要松开，
        // 否则那块内容会永久停在透明（淡入动画是 fill:'both'，撤掉即回到 0）
        var held = opts.holdEl ? [opts.holdEl] : []
        // 调用方通常已经在首帧前按住了，这里再兜一次：万一换了调用点忘了按，
        // 这一趟就会先实显一帧再淡入（那一下就是闪）。
        if (opts.holdEl) inkHold(opts.holdEl, true)
        var startedAt = (window.performance && performance.now) ? performance.now() : Date.now()
        // 'all'：整窗勾一遍（约 960ms 清场）；'detail'：只勾新展开的那一小块（约 680ms 清场），不重画外框；
        // 'panel'：底栏「工具」那张浮层，勾的是浮层自己的四边和里面的条目（约 720ms 清场）
        var scope = opts.scope === 'detail' ? 'detail' : (opts.scope === 'panel' ? 'panel' : 'all')
        var endAt = scope === 'detail' ? 680 : (scope === 'panel' ? 720 : 960)
        // 浮层不是「窗口」：不挂 is-window-tracing（那套配色是给整窗的），只画线
        var traces = scope !== 'panel'

        function now() { return (window.performance && performance.now) ? performance.now() : Date.now() }

        var defs = inkNode('defs', {})
        layer.appendChild(defs)

        // —— 排版没定就落笔，是之前所有「线插进字里」的根因 ——
        // 卡片一挂上就跑去量，那时异步数据还没回来、列表还是空的；线按空壳的位置画完，
        // 数据一到、内容把位置顶开，线就停在旧坐标上，看着就是从字中间穿过去。
        // 「工具」浮层之所以一直是好的：它一打开就是最终排版，没有后到的东西。
        // 所以这里改成：等排版安静下来才画；画完再变，就把笔画擦掉按新位置重画一遍。
        var painted = false
        var pace = 1
        var mutatedAt = now()
        var dirtyTimer = 0
        var fadeAnim = null
        var watcher = null
        // 兜底闸：整趟起笔最多 960ms。凡是过了 1.6s 还在「起笔态」的，一定是某条
        // 收场路径没走到（异步数据噪、动画被浏览器掐掉、别处抛错）。这时候界面已经是
        // 一屏白/空，必须无条件放行内容——宁可没有动画，也不能让窗口空着。
        var guardTimer = 0

        /** 叠上缓存进度的时长：重画那一遍不用再演满 960ms，快一点收 */
        function pd(ms) { return Math.max(0, Math.round(ms * pace)) }

        function stripStrokes() {
          if (fadeAnim) { try { fadeAnim.cancel() } catch (error) {} fadeAnim = null }
          pens.forEach(function (pen) { try { pen.anim.cancel() } catch (error) {} })
          pens.length = 0
          var kids = Array.prototype.slice.call(layer.childNodes) || []
          for (var i = 0; i < kids.length; i += 1) {
            if (kids[i] !== defs) { try { layer.removeChild(kids[i]) } catch (error) {} }
          }
          // 笔尖节点在 pens 里，笔画节点扫掉了，这里兜一次，别留孤儿
          for (var j = 0; j < kids.length; j += 1) {
            if (kids[j] !== defs && kids[j].parentNode === layer) layer.removeChild(kids[j])
          }
          // 遮罩也一起清：留着会让下一遍重画时 defs 越堆越多，id 也让浏览器一直解引用
          try {
            while (defs.firstChild) defs.removeChild(defs.firstChild)
          } catch (error) {}
          drawn.length = 0
        }

        function fadeOut(delay, duration) {
          if (fadeAnim) { try { fadeAnim.cancel() } catch (error) {} fadeAnim = null }
          if (!layer || typeof layer.animate !== 'function') return
          fadeAnim = layer.animate([{ opacity: '1' }, { opacity: '0' }], {
            delay: delay, duration: duration == null ? 245 : duration, fill: 'both',
          })
        }

        function watchLayout() {
          if (watcher || typeof MutationObserver !== 'function') return
          watcher = new MutationObserver(function () { onMutate() })
          try {
            watcher.observe(card, { childList: true, subtree: true, characterData: true })
          } catch (error) { watcher = null }
        }

        // 落笔之后排版又变了（异步数据晚到、日期条换行…），**一律撤掉**，不重画也不再硬画。
        // 重画会把已经浮出来的标题、控件、脚注再藏回去一遍，看着就是整窗闪一下；
        // 不撤则线停在旧坐标上，正好从输入框、文字中间穿过去——截图里那些穿模就是这么来的。
        // 预览稿的规矩是「错过时序就正常显示」：宁可这一趟不起笔，界面也停在完成态。
        // 但「变了」要看位置是不是真变了：文字内容变化、行内高亮不会挪框，不该白白撤掉动画。
        function onMutate() {
          if (stopped) return
          mutatedAt = now()
          if (!painted) return
          if (dirtyTimer) clearTimeout(dirtyTimer)
          dirtyTimer = setTimeout(function () {
            dirtyTimer = 0
            if (stopped || !painted) return
            if (!layoutMoved()) return
            abortPaint()
          }, 60)
        }

        // 抽出笔时记下的那些框，跟现在比一遍：只要有一个挪了，这趟线就已经错位
        function layoutMoved() {
          for (var i = 0; i < drawn.length; i += 1) {
            var item = drawn[i]
            var node = item.node
            if (!node || typeof node.getBoundingClientRect !== 'function') continue
            var box = null
            try { box = node.getBoundingClientRect() } catch (error) { box = null }
            if (!box) return true
            if (Math.abs(box.left - item.left) > 1 || Math.abs(box.top - item.top) > 1 ||
              Math.abs(box.width - item.width) > 1 || Math.abs(box.height - item.height) > 1) return true
          }
          return false
        }

        // 记一笔「这条线是按哪个框画的」，收笔时清空
        function remember(node) {
          if (!node || typeof node.getBoundingClientRect !== 'function') return
          var box = null
          try { box = node.getBoundingClientRect() } catch (error) { box = null }
          if (!box || !box.width || !box.height) return
          for (var i = 0; i < drawn.length; i += 1) if (drawn[i].node === node) return
          drawn.push({ node: node, left: box.left, top: box.top, width: box.width, height: box.height })
        }

        // 放行内容：撤掉「起笔态」把它们藏起来的那两样东西——卡片上的 is-window-tracing
        // 和各个小窗上的 ms-ink-hold。所有收场路径（正常清场、中途撤销、异常兜底）
        // 都必须先走这里，否则内容会永久停在 opacity:0。
        function releaseContent() {
          if (traces) { try { inkClass(card, false) } catch (error) {} }
          for (var h = 0; h < held.length; h += 1) { try { held[h].classList.remove('ms-ink-hold') } catch (error) {} }
          held.length = 0
        }

        function abortPaint() {
          if (stopped) return
          stopped = true
          if (timer) { clearTimeout(timer); timer = 0 }
          if (dirtyTimer) { clearTimeout(dirtyTimer); dirtyTimer = 0 }
          if (guardTimer) { clearTimeout(guardTimer); guardTimer = 0 }
          for (var le = 0; le < lates.length; le += 1) clearTimeout(lates[le])
          lates.length = 0
          if (watcher) { try { watcher.disconnect() } catch (error) {} watcher = null }
          if (raf) { cancelAnimationFrame(raf); raf = 0 }
          if (fadeAnim) { try { fadeAnim.cancel() } catch (error) {} fadeAnim = null }
          // 先撤配色、再撤动画：中间不落一帧透明
          releaseContent()
          for (var k = 0; k < rows.length; k += 1) { try { rows[k].classList.remove('ms-ink-row') } catch (error) {} }
          rows.length = 0
          // 淡入动画撤掉时 fill:both 会把内容留在透明态，必须先 cancel 再删层
          pens.forEach(function (pen) { try { pen.anim.cancel() } catch (error) {} })
          fades.forEach(function (anim) { try { anim.cancel() } catch (error) {} })
          fades.length = 0
          if (layer && layer.parentNode) layer.parentNode.removeChild(layer)
          layer = null
          if (opts.onDone) opts.onDone()
        }

        function penCount() {
          // 除了带笔尖的，还有 tip=false 的纯线（分隔线、条目第二笔），扫一遍图层上的 path 才准
          var n = 0
          var kids = Array.prototype.slice.call(layer.childNodes) || []
          for (var i = 0; i < kids.length; i += 1) {
            var tag = String((kids[i] && kids[i].tagName) || '').toLowerCase()
            if (tag === 'path') n += 1
          }
          return n
        }

        function paint() {
          stripStrokes()
          if (scope === 'detail') drawDetail()
          else if (scope === 'panel') drawPanel()
          else drawAll()
          // drawDetail 一个都没勾到时会自己收场，别把 painted 记成 true
          painted = !stopped && penCount() > 0
        }

        // 细实线勾一条：照预览稿的做法——可见线是实线，推进靠遮罩里那条看不见的白径。
        // 点线改成实线是这次唯一的视觉差异，笔速、笔尖、缓动都不动。
        function line(d, delay, duration, width, bright, tip) {
          // 工具浮层是主人亲口认可的那张基准（「工具的框打开的时候效果就挺好」），
          // 一动它就没有可比的了——它保持原样，点线也留着。
          if (scope === 'panel') return inkLine(layer, pens, d, delay, duration, width, bright, tip)
          // 打开的窗口：细实线，推进靠遮罩，这是这次唯一改的视觉。
          // 遮罩的框必须盖住整层：mask 默认只有 1×1，不传尺寸线会被裁得几乎看不见
          return inkSolid(layer, defs, pens, d, delay, duration, width, bright, tip, { w: vw, h: vh })
        }

        function show(node, delay, duration) {
          if (!node || typeof node.animate !== 'function') return
          fades.push(node.animate([{ opacity: '0' }, { opacity: '1' }], {
            delay: delay, duration: duration == null ? 175 : duration, easing: 'ease-out', fill: 'both',
          }))
        }

        /**
         * 内容显现：照预览稿 window-ink.js 的 show()——就是淡入，不裁切、不改布局。
         *
         * 预览稿里从来没有 clipPath：整块淡入看着是「从左上往右下依次出现」，
         * 靠的是每一组各自不同的 delay（头 227｜控制条 272｜正文 300｜脚注 390），
         * 不是一个盒子从左往右扫。之前用 inset 裁切扫一遍，和预览稿不是一回事。
         */
        function reveal(node, delay, duration) {
          if (!node || typeof node.animate !== 'function') return null
          var anim = null
          try {
            anim = node.animate([{ opacity: '0' }, { opacity: '1' }], {
              delay: delay, duration: duration == null ? 175 : duration, easing: 'ease-out', fill: 'both',
            })
          } catch (error) { anim = null }
          if (!anim) return null
          fades.push(anim)
          return anim
        }

        // 条目的「可见区」：找它所在的阅读区（会滚的那块），超出部分夹到边界。
        // 预览稿里是 node.closest('.reading')；正式版各窗口的阅读区类名不统一，这里按类名找。
        var READING_SELECTOR = '.ms-event-body, .ms-card-body, .ms-core-items, .ms-archive-items, .ms-kb-list'
        function readingView(node) {
          if (!node || typeof node.closest !== 'function') return null
          var box = null
          try { box = node.closest(READING_SELECTOR) } catch (error) { box = null }
          if (!box || typeof box.getBoundingClientRect !== 'function') return null
          var view = box.getBoundingClientRect()
          return view && view.height ? view : null
        }

        // 条目所在的格子可能被 grid/flex 拉伸得比内容高很多：事件检索是两列 grid，
        // 同一行按最高的那条一起撑开，于是框比文字大出几十上百像素，看着就是一整块
        // 空框压在内容旁边——「穿模」的观感有一半来自这里。预览稿里条目是贴着内容的，
        // 所以这里按「子元素合起来的高度」收框；收得明显不对就退回格子本身。
        function contentBox(node, box) {
          var kids = node && node.children ? node.children : null
          if (!kids || kids.length < 2) return box
          var top = Infinity
          var bottom = -Infinity
          var count = 0
          for (var i = 0; i < kids.length; i += 1) {
            var kid = kids[i]
            if (!kid || kid.nodeType !== 1 || kid.hidden) continue
            var style = null
            try { style = getComputedStyle(kid) } catch (error) { style = null }
            if (style && (style.position === 'absolute' || style.position === 'fixed' || style.display === 'none')) continue
            var kidBox = null
            try { kidBox = kid.getBoundingClientRect() } catch (error) { kidBox = null }
            if (!kidBox || !kidBox.height) continue
            if (kidBox.top < top) top = kidBox.top
            if (kidBox.bottom > bottom) bottom = kidBox.bottom
            count += 1
          }
          if (count < 2 || !isFinite(top) || !isFinite(bottom)) return box
          // 只收「格子明显比内容高」的情况；差不到 12px 就别抖，免得框贴着字变来变去
          if (box.height - (bottom - top) < 12) return box
          // 子元素跑到格子外面去了（绝对定位那类），说明这不是拉伸，别动
          if (top < box.top - 2 || bottom > box.bottom + 2) return box
          return { left: box.left, right: box.right, top: top, bottom: bottom, width: box.width, height: bottom - top }
        }

        // 把行框裁到卡片内沿。露出来的高度不够一行字（<12px）就算了，免得只描出一条毛边。
        function fitInCard(box) {
          var cb = null
          try { cb = card.getBoundingClientRect() } catch (error) { cb = null }
          if (!cb || !cb.height) return box
          var edge = 1.5
          var top = Math.max(box.top, cb.top + edge)
          var bottom = Math.min(box.bottom, cb.bottom - edge)
          var left = Math.max(box.left, cb.left + edge)
          var right = Math.min(box.right, cb.right - edge)
          if (bottom - top < 12 || right - left < 60) return null
          return { left: left, top: top, right: right, bottom: bottom, width: right - left, height: bottom - top }
        }

        function insideCard(box) {
          var cb = null
          try { cb = card.getBoundingClientRect() } catch (error) { cb = null }
          if (!cb || !cb.height) return true
          return box.top >= cb.top + 1.5 && box.bottom <= cb.bottom - 1.5 &&
            box.left >= cb.left + 1.5 && box.right <= cb.right - 1.5
        }

        // 沿真实轮廓勾一条：左竖 + 上下横，两笔错开 24ms；左上角一颗钉。
        // 超出可视区的部分夹到边界，墨线不会画到卡外面去。
        function around(node, delay, bright, view, quiet) {
          if (!node || typeof node.getBoundingClientRect !== 'function') return false
          // 行框贴**整格**，不按文字收缩：主页要的是「空白也一起框进去」，
          // 收缩之后每格高度不一、下面留一大块白反倒难看。contentBox 留给需要贴字的地方用。
          var box = node.getBoundingClientRect()
          if (!box || !box.width || !box.height) return false
          // 压在卡片边上的行（列表滚到一半那种）不跳过，而是把框**裁到卡片内沿**：
          // 既有框，又不会有一条线或一颗钉跑到卡片外面去。
          box = fitInCard(box)
          if (!box) return false
          // 视口外的行一律不描：记忆档案这种列表有九百多条，以前每条都建节点、跑动画，
          // 点一下「对话」就卡死。预览稿也只描看得见的那几行，看不看的都别管。
          if (typeof window !== 'undefined' && window.innerHeight) {
            if (box.top >= window.innerHeight || box.bottom <= 0) return false
          }
          // 一趟起笔描的行数也设个上限：小窗口里塞几十行时别把整页算力吃掉
          if (!quiet && rows.length >= 28) return false
          if (view && view.bottom != null && box.top >= view.bottom - 4) return false
          // 全部先除回卡片自己的 CSS 像素：图谱缩放时 rect 是放大过的，直接用会画到卡片外面去
          var top = view && view.top != null ? Math.max(box.top, view.top) : box.top
          var bottom = view && view.bottom != null ? Math.min(box.bottom, view.bottom) : box.bottom
          var l = (box.left - originLeft) / scale + .75
          var r = (box.right - originLeft) / scale - .75
          var t = (top - originTop) / scale + .75
          var y = (bottom - originTop) / scale - .75
          // scale 恒为 1：坐标系和 rect 一致，不做任何换算
          if (y - t < 18 || r <= l) return false
          // 参与起笔的这一组先藏起来，等线走到再淡进来；没参与（可视区外、后来才有的）不藏，别让它闪
          // quiet：内容是已经显示着的（单条展开的那块），只描轮廓不改透明度，否则会先闪没再淡回来
          if (!quiet) {
            node.classList.add('ms-ink-row')
            rows.push(node)
          }
          // 线宽照预览稿：亮笔 1.65、第二笔 1.25，普通条目两笔 1.25/1.15
          line('M' + l + ' ' + t + 'H' + r + 'V' + y, delay, 240, bright ? 1.65 : 1.25, bright)
          line('M' + l + ' ' + t + 'V' + y + 'H' + r, delay + 24, 230, 1.15, false)
          // 记下这个框：后面排版一动就靠它判断「线是不是已经错位了」
          remember(node)
          var pin = inkNode('circle', { 'class': 'ms-sheet-ink-pin', r: bright ? 3 : 2.4, cx: l, cy: t })
          layer.appendChild(pin)
          show(pin, delay, 105)
          // 内容淡入，不是裁切扫过（预览稿 show(node, delay + 142)）。
          // 必须排在自己那条线后面：提前淡入会变成「字先出来、线后描」，正是穿模的观感。
          if (!quiet) reveal(node, delay + 142, 175)
          return true
        }

        function tick() {
          raf = 0
          if (stopped) return
          try {
            var moving = false
            for (var i = 0; i < pens.length; i += 1) {
              var pen = pens[i]
              var at = Number(pen.anim.currentTime)
              if (!isFinite(at)) at = 0
              var t = at - pen.delay
              if (t < 0) { pen.head.style.opacity = '0'; moving = true; continue }
              if (t > pen.duration) { pen.head.style.opacity = '0'; continue }
              var len = 0
              try { len = pen.path.getTotalLength() } catch (error) { len = 0 }
              if (!len) { pen.head.style.opacity = '0'; continue }
              // 笔尖跟着缓动走，不是按时间匀速：揭开线的那条动画已经带了 cubic-bezier，
              // 这里读它的进度，笔才会贴着笔头停下来，而不是和线脱开。
              var progress = t / pen.duration
              try {
                var timing = pen.anim.effect && pen.anim.effect.getComputedTiming
                  ? pen.anim.effect.getComputedTiming() : null
                if (timing && isFinite(timing.progress)) progress = timing.progress
              } catch (error) {}
              if (!(progress > 0)) progress = 0
              if (progress > 1) progress = 1
              var point = pen.path.getPointAtLength(len * progress)
              pen.head.style.opacity = '1'
              pen.head.setAttribute('transform', 'translate(' + point.x.toFixed(2) + ' ' + point.y.toFixed(2) + ')')
              moving = true
            }
            if (moving) raf = requestAnimationFrame(tick)
          } catch (error) {
            clear()
          }
        }

        function addRows(offset) {
          if (stopped || rowsDrawn) return 0
          // 数据来得太晚就别再补描了：那会儿整层已经在淡出，描了也看不见
          if (now() - startedAt > 640) { rowsDrawn = true; return 0 }
          var nodes = card.querySelectorAll(opts.rowSelector || '.ms-event-row')
          if (!nodes || !nodes.length) return 0
          rowsDrawn = true
          var body = opts.viewSelector ? card.querySelector(opts.viewSelector) : card.querySelector('.ms-event-body')
          var view = null
          if (body && typeof body.getBoundingClientRect === 'function') view = body.getBoundingClientRect()
          var count = 0
          for (var i = 0; i < nodes.length; i += 1) {
            if (around(nodes[i], rowDelay(i, offset), false, view)) count += 1
          }
          return count
        }

        function schedule() {
          if (timer) clearTimeout(timer)
          var left = Math.max(0, endAt - (now() - startedAt))
          timer = setTimeout(clear, left)
        }

        function clear() {
          if (stopped) return
          stopped = true
          if (timer) { clearTimeout(timer); timer = 0 }
          if (dirtyTimer) { clearTimeout(dirtyTimer); dirtyTimer = 0 }
          if (guardTimer) { clearTimeout(guardTimer); guardTimer = 0 }
          if (watcher) { try { watcher.disconnect() } catch (error) {} watcher = null }
          if (raf) { cancelAnimationFrame(raf); raf = 0 }
          if (fadeAnim) { try { fadeAnim.cancel() } catch (error) {} fadeAnim = null }
          // 先撤配色、再撤动画，中间不落一帧，正文不会先透明一下
          if (traces) inkClass(card, false)
          // 裁切是临时样式，清场时必须逐条还回去，否则会留下半截被裁掉的内容
          for (var c = 0; c < clipped.length; c += 1) {
            try {
              var node = clipped[c]
              if (node && node.style && node.style.clipPath) {
                node.style.clipPath = ''
                if (!node.getAttribute || !node.getAttribute('style')) node.removeAttribute('style')
              }
            } catch (error) {}
          }
          clipped.length = 0
          for (var k = 0; k < rows.length; k += 1) rows[k].classList.remove('ms-ink-row')
          rows.length = 0
          for (var hi = 0; hi < held.length; hi += 1) held[hi].classList.remove('ms-ink-hold')
          held.length = 0
          pens.forEach(function (pen) { try { pen.anim.cancel() } catch (error) {} })
          fades.forEach(function (anim) { try { anim.cancel() } catch (error) {} })
          if (layer && layer.parentNode) layer.parentNode.removeChild(layer)
          if (opts.onDone) opts.onDone()
        }

        /**
         * 小窗里的内容：按「从左上角到右下角」一块块浮出来。
         *
         * 预览稿里这件事是靠「每个节点各自一个 around()，delay 依次 +45/58」做出来的；
         * 小窗只有一个节点，所以把同一套节奏下放到它里面的子块：
         * 前四块 58ms 一档，之后合批成 18ms，并且封顶在 340ms——
         * 小窗 680ms 就清场，排到那之后的内容会来不及露脸就被撤掉（看着像蹦出来）。
         * 只淡入、不再给每块描框：预览稿也没有给 source 里的段落画框，
         * 上次「一层层叠框」就是给子块也画了轮廓。
         */
        var BLOCK_GAP = 58
        var BLOCK_CAP = 340
        function detailBlocks(piece, base) {
          if (!piece || !piece.children) return 0
          var count = 0
          for (var i = 0; i < piece.children.length; i += 1) {
            var kid = piece.children[i]
            if (!kid || kid.nodeType !== 1 || kid.hidden) continue
            // 不可见的（display:none 的标签、空占位）跳过，否则会多排一档空等
            var box = null
            try { box = kid.getBoundingClientRect ? kid.getBoundingClientRect() : null } catch (error) { box = null }
            if (!box || !box.width || !box.height) continue
            var step = count < 4 ? count * BLOCK_GAP : 4 * BLOCK_GAP + (count - 4) * Math.max(6, Math.round(BLOCK_GAP / 3))
            reveal(kid, base + Math.min(BLOCK_CAP, step), 175)
            count += 1
          }
          return count
        }

        // 要画的东西先算成一组「笔画」，等卡片位置稳定了再落笔——
        // 卡片自己可能正在播进场动画，那一刻量到的矩形只是动画起点。
        function drawDetail() {
          // 局部展开：只把目标那一块勾出来，窗外框一律不碰（方案 §1 最后一行）
          var targets = []
          try {
            if (opts.target) targets = [opts.target]
            else if (opts.targetSelector) targets = Array.prototype.slice.call(card.querySelectorAll(opts.targetSelector), 0, 8)
          } catch (error) { targets = [] }
          var picked = 0
          for (var dI = 0; dI < targets.length; dI += 1) {
            var piece = targets[dI]
            var base = pd(Math.min(dI, 3) * 45)
            // 小窗自己的轮廓：亮笔两笔 + 左上角一颗钉（quiet=true 表示「不整块藏起来」，
            // 改由 detailBlocks 把小窗里的内容一块块浮出来，见下）。
            // 这里的 view 要传阅读区：小窗常常在下半屏、甚至被滚出去一半，
            // 不夹边界就会把框画到滚动区外面去。
            if (!around(piece, base, true, readingView(piece), true)) continue
            picked += 1
            // 小窗自己的轮廓先勾出来，整块内容照预览稿从 142ms 起淡入（175ms）。
            // 里面的子块在 detailBlocks 里从同一时刻一块块往下排——这是主人要的
            // 「窗口里的小窗口也要有起笔」，预览稿里没有这一层，所以只加子块、不改父层节奏。
            reveal(piece, base + 142, 175)
            detailBlocks(piece, base + 142)
          }
          if (!picked) { clear(); return }
          fadeOut(pd(410), 245)
          schedule()
          raf = requestAnimationFrame(tick)
        }

        function drawAll() {
          // —— 时序照预览稿 window-ink.js：18/42 起笔两路合框，190/262 两条分隔线，
          //    227/272/390 三组淡入，条目 285 起每 58ms 一档。线宽也照它：
          //    外框 1.85/1.7（比条目重一档），分隔线 1.1，条目 1.65/1.25。
          var l = 1.4
          var r = vw - 1.4
          var t = 1.6
          var b = vh - 1.4
          // 每个窗口把「头/控制条/正文/脚注」用 data-ink 标出来，这里按 DOM 顺序取，
          // 不同卡（事件、日结、旧日、知识、人物、档案、弹窗）共用同一套时序
          var heads = card.querySelectorAll('[data-ink="head"]')
          var controlsList = card.querySelectorAll('[data-ink="controls"]')
          var foots = card.querySelectorAll('[data-ink="foot"]')
          line('M' + l + ' ' + t + 'H' + r + 'V' + b, pd(18), pd(570), 1.85, true)
          line('M' + l + ' ' + t + 'V' + b + 'H' + r, pd(42), pd(560), 1.7, true)

          // 分隔线只沿**真实存在的那条边框**画，不用「控件的某个高度」横贯整窗：
          // 之前就是拿控件 bottom 当纵坐标画一条通栏线，控件里还嵌着搜索框，
          // 一旦内容晚到、控件变高变矮，这条线就正好从输入框和按钮中间穿过去。
          function borderLine(top, delay, duration) {
            if (!(top > t + 8) || !(top < b - 8)) return
            line('M' + l + ' ' + top + 'H' + r, pd(delay), pd(duration), 1.1, false)
          }
          // 按钮/输入框这类「实控件」不用通栏横线从中间穿过去，而是贴着它自己的四边勾一圈：
          // 线永远在控件外围走，框里概不落笔——主人说的「穿模」就是通栏线横切控件造成的。
          function band(node, delay, duration, width) {
            if (!node) return false
            var bb = node.getBoundingClientRect()
            if (!bb || bb.height < 6 || bb.width < 24) return false
            if (!insideCard(bb)) return false
            var x1 = Math.round((bb.left - originLeft) * 100) / 100 + .6
            var x2 = Math.round((bb.right - originLeft) * 100) / 100 - .6
            var y1 = Math.round((bb.top - originTop) * 100) / 100 + .6
            var y2 = Math.round((bb.bottom - originTop) * 100) / 100 - .6
            if (x2 - x1 < 8 || y2 - y1 < 6) return false
            var w = width || 1.15
            line('M' + x1 + ' ' + y1 + 'H' + x2 + 'V' + y2, pd(delay), pd(duration), w, true)
            line('M' + x1 + ' ' + y1 + 'V' + y2 + 'H' + x2, pd(delay + 18), pd(duration - 12), w, true)
            return true
          }
          // 这些控件的版式会晚一帧才定（日期格子换行、滚动条出现），当场量的框会歪到字上。
          // 所以放到轮到它的那一刻再去量：量的就是它最终的样子。
          function bandLater(node, delay, duration, width) {
            if (!node) return
            lates.push(setTimeout(function () {
              if (stopped || !layer || !layer.isConnected) return
              band(node, 0, duration, width)
            }, pd(delay)))
          }
          if (controlsList.length) {
            var cbox = controlsList[0].getBoundingClientRect()
            // 事件检索：日期那一排、搜索框各勾一个框，替代原来那条横贯整窗的分隔线。
            var chipsEl = card.querySelector('.ms-event-chips')
            var searchEl = card.querySelector('.ms-event-search')
            if (chipsEl || searchEl) {
              bandLater(chipsEl, 190, 300)
              bandLater(searchEl, 246, 300)
              var tabsEl = card.querySelector('.ms-event-tabs')
              if (tabsEl) {
                var tbox = tabsEl.getBoundingClientRect()
                if (tbox && tbox.height) borderLine(tbox.bottom - originTop - .6, 170, 320)
              }
            } else if (cbox && cbox.height) {
              borderLine(cbox.bottom - originTop - .6, 190, 340)
            }
          }

          for (var hI = 0; hI < heads.length; hI += 1) reveal(heads[hI], pd(227), pd(290))
          for (var cI = 0; cI < controlsList.length; cI += 1) reveal(controlsList[cI], pd(272), pd(270))
          if (foots.length) {
            var fbox = foots[0].getBoundingClientRect ? foots[0].getBoundingClientRect() : null
            if (fbox && fbox.height) borderLine(fbox.top - originTop + .5, 262, 330)
            for (var fI = 0; fI < foots.length; fI += 1) reveal(foots[fI], pd(390), pd(250))
          }
          // 正文里的静态块（说明、日结文本、弹窗里的一个个字段）跟着第三组浮出。
          // 节奏和条目完全一致：`285 + min(i,6)*58`，不再另开一套 45/18 的错峰——
          // 预览稿里所有正文单元（.event-row/.line/.source）走的是同一条时间轴。
          var statics = card.querySelectorAll('[data-ink="body"]')
          for (var st = 0; st < statics.length; st += 1) {
            reveal(statics[st], pd(rowDelay(st, 285)), 240)
          }

          // 正文里一列按钮/条目（人物、人格区、约定、档案列表、知识条目…）逐条沿真实轮廓勾。
          // 不再截前 7 条：之前那个上限正是「靠下两条没有线框」的原因，视口里的全要勾。
          var listRows = card.querySelectorAll(opts.rowsSelector ||
            '.ms-core-item, .ms-archive-row, .ms-kb-item, .ms-kb-doc')
          for (var lr = 0; lr < listRows.length; lr += 1) {
            around(listRows[lr], pd(rowDelay(lr, 285)), false, readingView(listRows[lr]), false)
          }
          if (opts.rows !== false) addRows(285)
          // 预览稿：整层 690ms 起淡出 245ms，960ms 清场。
          // 漏了这一步，线会一直亮到清场那一刻再一下子消失，看着像被裁掉。
          fadeOut(pd(690), 245)
          schedule()
          raf = requestAnimationFrame(tick)
        }

        // 条目错峰：照预览稿 window-ink.js 的 `285 + Math.min(i, 6) * 58`。
        // 关键在 min：第 7 条往后**全部封顶在 348ms**，不再往后累加。
        // 原来是前四条 58ms、后面挤成 14ms——那等于后段几乎同时出现，
        // 和预览里「一条接一条」的节奏不是一回事。
        function rowDelay(i, base) {
          return base + Math.min(i, 6) * 58
        }

        // 底栏「工具」浮层：沿它自己的四边打底，然后按真实排布把每一项勾一遍。
        // 它是弹出的小板子，没有头的分隔线和脚注，所以不套整窗那套三段时序。
        function drawPanel() {
          var l = 1.4
          var r = vw - 1.4
          var t = 1.6
          var b = vh - 1.4
          line('M' + l + ' ' + t + 'H' + r + 'V' + b, pd(0), pd(440), 1.85, true)
          line('M' + l + ' ' + t + 'V' + b + 'H' + r, pd(22), pd(430), 1.7, true)
          var items = []
          try { items = Array.prototype.slice.call(card.querySelectorAll(opts.rowSelector || 'button'), 0, 14) } catch (error) { items = [] }
          var delay = pd(150)
          for (var i = 0; i < items.length; i += 1) {
            if (around(items[i], delay, false, null, false)) delay += pd(46)
          }
          fadeOut(pd(470), 230)
          schedule()
          raf = requestAnimationFrame(tick)
        }

        // 起笔的时刻：照预览稿 window-ink.js——draw() 是在「卡片已经插进 DOM」的同一个
        // 任务里同步调用的，所以墨线的 delay 从「点开」那一刻开始算。
        // 这里同样同步落笔，只在一件事上退让：卡片的框还没有尺寸（React 刚插入、还没排版）。
        // 以前是「等卡片位置稳两帧 + 排版安静 120ms」，实测把整条时间轴推后了 120~220ms：
        // 头/控制条/脚注晚 200ms 才浮出来，看起来就是「先出线、字慢慢来」，和预览不是一回事。
        // 排版真变了也不怕：watchLayout 会测出框挪了，abortPaint 让内容直接落回完成态。
        var stableTries = 0
        function waitStable() {
          if (stopped) return
          // 整个起笔链在 rAF/同步调用里，createWindowInk 外面那层 try/catch 兜不住它。
          // paint() 一抛错，卡片上的 is-window-tracing 就撤不掉，内容停在 opacity:0——
          // 那就是「点开白屏卡住」。这里自己兜住：出错就当这一趟没起笔，立刻放行内容。
          try {
            var box = card.getBoundingClientRect()
            if ((!box || !box.width || !box.height) && stableTries < 3) {
              stableTries += 1
              raf = requestAnimationFrame(waitStable)
              return
            }
            restabilize()
            startedAt = now()
            paint()
          } catch (error) {
            console.debug('[memory-atlas] sheet ink paint', error)
            abortPaint()
          }
        }

        // 局部起笔：目标块压根没有就不用等了，直接收场
        if (scope === 'detail') {
          var preTarget = null
          try { preTarget = opts.target || (opts.targetSelector ? card.querySelector(opts.targetSelector) : null) } catch (error) { preTarget = null }
          var preBox = preTarget && preTarget.getBoundingClientRect ? preTarget.getBoundingClientRect() : null
          if (!preBox || !preBox.width || !preBox.height) { clear(); return null }
        }
        // 同步落笔（和预览稿一样：draw() 在卡片插进 DOM 的同一个任务里就开始计时）。
        // 只等「卡片还没排出尺寸」这一种情况，那是最多三帧的事。
        waitStable()
        watchLayout()
        // 兜底闸：整趟起笔 960ms 就该清场，1.6s 还没结束说明某条收场路径没走到
        // （动画被浏览器掐掉、定时器被节流、别处抛错）。那时候界面已经是一屏空白，
        // 必须无条件按正常方式收场——宁可没有动画，也不能让窗口一直空着。
        guardTimer = setTimeout(function () {
          guardTimer = 0
          if (stopped) return
          console.debug('[memory-atlas] sheet ink guard release')
          clear()
        }, 1600)

        var run = {
          startedAt: startedAt,
          addRows: function (offset) { return scope === 'detail' ? 0 : addRows(offset == null ? 285 : offset) },
          stop: function () {
            if (stopped) return
            stopped = true
            if (timer) { clearTimeout(timer); timer = 0 }
            if (dirtyTimer) { clearTimeout(dirtyTimer); dirtyTimer = 0 }
            if (guardTimer) { clearTimeout(guardTimer); guardTimer = 0 }
            if (watcher) { try { watcher.disconnect() } catch (error) {} watcher = null }
            if (raf) { cancelAnimationFrame(raf); raf = 0 }
            // 松手必须放在撤销淡入之前：淡入是 fill:'both'，撤掉的那一刻节点会落回
            // CSS 给它的透明度；要是还按着，落回去的就是 0（内容再也看不见）。
            releaseContent()
            // 动画必须显式 cancel：淡入是 fill:'both'，中途关窗不撤掉的话，
            // 那几个节点会永久停在半透明（下一趟再看这张卡就是一块糊的）。
            pens.forEach(function (pen) { try { pen.anim.cancel() } catch (error) {} })
            fades.forEach(function (anim) { try { anim.cancel() } catch (error) {} })
            fades.length = 0
            if (fadeAnim) { try { fadeAnim.cancel() } catch (error) {} fadeAnim = null }
            if (layer && layer.parentNode) layer.parentNode.removeChild(layer)
            for (var c = 0; c < clipped.length; c += 1) {
              try {
                var node = clipped[c]
                if (node && node.style && node.style.clipPath) {
                  node.style.clipPath = ''
                  if (!node.getAttribute || !node.getAttribute('style')) node.removeAttribute('style')
                }
              } catch (error) {}
            }
            clipped.length = 0
            for (var k = 0; k < rows.length; k += 1) rows[k].classList.remove('ms-ink-row')
            rows.length = 0
            if (traces) inkClass(card, false)
          },
        }
        inkRuns.set(card, run)
        return run
      } catch (error) {
        try { if (layer && layer.parentNode) layer.parentNode.removeChild(layer) } catch (inner) {}
        console.debug('[memory-atlas] sheet ink', error)
        return null
      }
    }

    /**
     * 所有窗口共用的起笔：打开（或点重播）时点线把窗口勾一遍，勾到哪组哪组才出现。
     *
     * 返回 [tracing, ref]，卡片 className 上挂 ' is-window-tracing'，ref 给卡片；
     * 卡片内部把「头/控制条/脚注/正文静态块」标上 data-ink，时序由 createWindowInk 统一给。
     * 换标签、换日期、翻页都不重播——只有 open 从 false 变 true 或 play 变了才播。
     */
    function useWindowInk(open, play) {
      var ref = useRef(null)
      var [tracing, setTracing] = useState(!!open)
      useLayoutEffect(function () {
        if (!open) { setTracing(false); return }
        var card = ref.current
        if (!card) { setTracing(false); return }
        var cancelled = false
        var run = null
        setTracing(true)
        inkClass(card, true)
        // 和预览稿一样：卡片插进 DOM 的同一个任务里就落笔（draw() 是同步调的）。
        // 以前这里多等一帧，加上遮罩那一下的光栅化，点开之后要半秒才看见第一根线。
        run = createWindowInk(card, {
          onDone: function () {
            if (cancelled) return
            inkClass(card, false)
            setTracing(false)
          },
        })
        if (!run) { inkClass(card, false); setTracing(false) }
        return function () {
          cancelled = true
          if (run) run.stop()
          inkClass(card, false)
          setTracing(false)
        }
      }, [open, play])
      return [tracing, ref]
    }

    /**
     * 局部展开的起笔：整窗早就画完了，这是后来展开的一小块（原话、残影、文档全文）。
     *
     * 只勾这一块，约 680ms 清场，绝不重画外框——否则看着就像整个窗重播了一遍。
     * token 一变就重画一次；整窗那趟还在跑（卡片挂着 is-window-tracing）时让路。
     *
     * 目标块是「刚插进来」的（展开才渲染），必须等它量出真实矩形再落笔：
     * 以前下一帧就去量，量到的是首帧（有时是 0 高），around() 直接放弃，
     * 于是展开的那一小块根本没有起笔——看着只有外框会动、点开的地方是硬切。
     * 同一张卡里可能先后展开好几块，按 token 记账，一块只勾一次。
     */
    function useDetailInk(active, cardRef, targetRef, token) {
      useLayoutEffect(function () {
        if (!active) return
        var card = cardRef.current
        var target = targetRef.current
        if (!card || !target) return
        var cancelled = false
        var run = null
        var tries = 0
        var frame = 0
        // 首帧之前就按住：小窗是刚插进来的，落笔要等排版稳（至少两帧），
        // 这一段里它会实打实显示出来，然后才被淡入拽回 0——那一下就是「点开闪一下」。
        // 必须在「整窗还在起笔」的判断之前按：那个判断以前是直接 return，
        // 于是刚打开窗口就点开的条目，连按住都没做，先亮一帧再说。
        inkHold(target, true)
        function attempt() {
          frame = 0
          if (cancelled) return
          if (!target.isConnected) return
          // 整窗那趟还在跑：先把它好聚好散地收掉（外框立刻定型、正文放行），
          // 再落这一块的笔。以前是干等最多 90 帧，小窗就一直被按在透明里——
          // 刚打开窗口就点开条目，会觉得点了一两秒什么都没有。
          var outer = inkRuns.get(card)
          if (outer && card.classList.contains('is-window-tracing')) {
            try { outer.stop() } catch (error) {}
            inkRuns.delete(card)
            if (tries < 3) {
              tries += 1
              frame = requestAnimationFrame(attempt)
              return
            }
          }
          var box = target.getBoundingClientRect ? target.getBoundingClientRect() : null
          // 还没量出高度就再等一帧（最多 20 帧，等不到也按现状硬画一次）
          if ((!box || box.height < 18) && tries < 20) {
            tries += 1
            frame = requestAnimationFrame(attempt)
            return
          }
          run = createWindowInk(card, { scope: 'detail', target: target, holdEl: target })
          // 起笔没跑起来（reduced-motion、尺寸为 0…）就别让它一直透明着
          if (!run) inkHold(target, false)
        }
        frame = requestAnimationFrame(attempt)
        return function () {
          cancelled = true
          if (frame) cancelAnimationFrame(frame)
          if (run) run.stop()
          inkHold(target, false)
        }
      }, [active, token])
    }

    /**
     * 所有窗口共用一趟起笔：新出现的 .ms-card 自动勾一遍。
     *
     * 以前只在事件检索、旧日档案、知识群岛三个组件里各接一次，人物、区域档案、
     * 记忆档案、记录卡、人格区这些都没人管。这里改成盯 DOM：只要挂上来一张卡就勾，
     * 一张卡只勾一次（WeakSet 记着），所以切标签、换日期不会重播。
     * 三张自己接了 useWindowInk 的卡（事件检索/旧日档案/知识群岛）跳过，免得勾两遍。
     */
    var INK_OWN = '.ms-day-sheet,.ms-kb-sheet,.ms-archive-list,.ms-record,.ms-region-archive'
    // 除 .ms-card 之外，还有几种「窗口」也是独立一块：弹窗、约定/人物那种小卡。
    // 它们没有 ms-card 前缀，得按选择器一起认，不然打开就是硬切出来。
    var INK_EXTRA = '.ms-modal,.ms-core-card'
    function useAutoSheetInk(rootRef) {
      useEffect(function () {
        var root = rootRef && rootRef.current
        if (!root || typeof MutationObserver !== 'function') return
        var runs = []
        var seen = typeof WeakSet === 'function' ? new WeakSet() : null
        var dead = false
        function isWindow(node) {
          if (!node || node.nodeType !== 1 || !node.classList) return false
          if (node.classList.contains('ms-card')) return true
          return !!(node.matches && node.matches(INK_EXTRA))
        }
        function maybe(node) {
          if (dead || !isWindow(node)) return
          if (node.matches && node.matches(INK_OWN)) return
          if (node.classList.contains('is-window-tracing')) return
          if (seen) {
            if (seen.has(node)) return
            seen.add(node)
          }
          // 卡片这时可能还在播进场动画，createWindowInk 自己会等矩形连着两帧不变再落笔
          inkClass(node, true)
          var made = createWindowInk(node, {
            onDone: function () { inkClass(node, false) },
          })
          if (made) runs.push(made)
          else inkClass(node, false)
        }
        function scan(node) {
          maybe(node)
          if (node && node.querySelectorAll) {
            var inner = node.querySelectorAll(INK_EXTRA.split(',').map(function (s) { return s.trim() }).join(','))
            for (var i = 0; i < inner.length; i += 1) maybe(inner[i])
            var cards = node.querySelectorAll('.ms-card')
            for (var k = 0; k < cards.length; k += 1) maybe(cards[k])
          }
        }
        var observer = new MutationObserver(function (list) {
          for (var i = 0; i < list.length; i += 1) {
            var added = list[i].addedNodes || []
            for (var k = 0; k < added.length; k += 1) scan(added[k])
          }
        })
        observer.observe(root, { childList: true, subtree: true })
        // 挂载时就已经开着的卡（比如带着档案面板进来）不会触发 MutationObserver，补扫一遍
        var firstScan = requestAnimationFrame(function () {
          firstScan = 0
          if (dead) return
          scan(root)
        })
        return function () {
          dead = true
          if (firstScan) cancelAnimationFrame(firstScan)
          observer.disconnect()
          runs.forEach(function (run) { try { run.stop() } catch (error) {} })
          runs.length = 0
        }
      }, [])
    }

    /**
     * 底栏「工具」展开的那张浮层：沿它自己的四边起笔，条目从左到右显现。
     *
     * 接在原生 details 的真实开合状态上（toggle 事件），不是只听鼠标点 summary；
     * 选择日期、切运行状态时浮层还开着就不重播——那只是内容变了，不是重新打开。
     */
    function useToolInk(detailsRef, popRef) {
      useEffect(function () {
        var details = detailsRef && detailsRef.current
        var pop = popRef && popRef.current
        if (!details || !pop || typeof details.addEventListener !== 'function') return
        var run = null
        var frames = []
        function stopIt() {
          if (run) { try { run.stop() } catch (error) {} run = null }
        }
        function onToggle() {
          stopIt()
          if (!details.open) return
          // 浮层从 display:none 变 grid 要下一帧才排好，量早了全是 0 宽
          var frame = requestAnimationFrame(function () {
            if (!details.open || !pop.isConnected) return
            run = createWindowInk(pop, {
              scope: 'panel',
              rowSelector: 'button, .m-more-label',
              viewSelector: null,
              onDone: function () { run = null },
            })
          })
          frames.push(frame)
        }
        details.addEventListener('toggle', onToggle)
        return function () {
          details.removeEventListener('toggle', onToggle)
          frames.forEach(function (f) { cancelAnimationFrame(f) })
          frames.length = 0
          stopIt()
        }
      }, [])
    }

    /**
     * 事件检索 + 日结：同一张卡、同一个日期。
     *
     * 上面「事件索引」是那一天里值得单独追问的条目，关键词只搜这一天的标题、摘要和关键词；
     * 下面「日结」是原来那四段，行为、落盘规则一个字没改。
     * 只读：看、搜、展开都不写库、不续命、不调模型；日结那个 generate=1 是原来就有的懒生成。
     * 数据：/api/orbit/events（新，只读）与 /api/orbit/digest（原样）。
     */
    var SHEET_TABS = [{ id: 'events', label: '事件索引' }, { id: 'digest', label: '日结' }]
    function EventSheet(props) {
      var scope = props.scope
      // 桌面仅查看本域，查询参数无权合并其他聊天。
      var withIndex = true
      var mergeQS = ''
      var [tab, setTab] = useState(withIndex ? 'events' : 'digest')
      var [days, setDays] = useState(null)
      var [day, setDay] = useState(null)
      var [index, setIndex] = useState(null)
      var [openId, setOpenId] = useState('')
      var [detail, setDetail] = useState(null)
      var [digest, setDigest] = useState(null)
      var [query, setQuery] = useState('')
      var [applied, setApplied] = useState('')
      var [busy, setBusy] = useState(false)
      var [error, setError] = useState('')
      var closeRef = useRef(null)
      var cardRef = useRef(null)
      var inkRef = useRef(null)
      var detailRef = useRef(null)
      var wantRef = useRef('')
      // 起笔那不到一秒里卡片是「没上色」的，靠这个状态挂 .is-tracing；打开即 true，所以第一帧就不闪
      var [tracing, setTracing] = useState(true)

      // 日子：日结有东西的那几天，加上索引真有可查条目那几天，并起来
      useEffect(function () {
        if (!props.open) return
        var controller = new AbortController()
        setDays(null); setDay(null); setIndex(null); setDigest(null)
        setOpenId(''); setDetail(null); setError(''); setApplied('')
        var digestDays = fetch(API + '/digest?scope=' + scope + mergeQS + '&list=1&limit=30', { signal: controller.signal })
          .then(function (response) { return response.json() })
          .then(function (json) { return json && json.ok && Array.isArray(json.days) ? json.days : [] })
          .catch(function () { return [] })
        var indexDays = withIndex
          ? fetch(API + '/events?scope=' + scope + mergeQS + '&list=1&limit=30', { signal: controller.signal })
            .then(function (response) { return response.json() })
            .then(function (json) { return json && json.ok && Array.isArray(json.days) ? json.days : [] })
            .catch(function () { return [] })
          : Promise.resolve([])
        Promise.all([digestDays, indexDays]).then(function (lists) {
          if (controller.signal.aborted) return
          var merged = []
          ;(lists[0] || []).concat(lists[1] || []).forEach(function (key) {
            if (merged.indexOf(key) < 0) merged.push(key)
          })
          merged.sort(); merged.reverse()
          setDays(merged)
          // 默认落在「最近真有事件可查」的一天；没有索引的日子才退回日结那天
          setDay((lists[1] && lists[1][0]) || merged[0] || null)
        })
        return function () { controller.abort() }
      }, [props.open, scope])

      // 当天索引；有关键词就只搜这一天
      useEffect(function () {
        if (!props.open || tab !== 'events' || !day) return
        var controller = new AbortController()
        setBusy(true); setError('')
        var url = API + '/events?scope=' + scope + mergeQS + '&date=' + encodeURIComponent(day)
          + (applied ? '&q=' + encodeURIComponent(applied) : '')
        fetch(url, { signal: controller.signal })
          .then(function (response) { return response.json() })
          .then(function (json) {
            if (controller.signal.aborted) return
            setBusy(false)
            if (!json || !json.ok) { setIndex(null); setError((json && json.error) || '读取失败'); return }
            setIndex(json)
          })
          .catch(function () {
            if (!controller.signal.aborted) { setBusy(false); setIndex(null); setError('这一天的事件读取失败。') }
          })
        return function () { controller.abort() }
      }, [props.open, tab, day, applied, scope])

      // 展开来源：按事件 id 回查，服务端会重新验一次可见性和层级
      useEffect(function () {
        if (!props.open || !day || !openId) return
        var controller = new AbortController()
        setDetail(null)
        var found = (index && Array.isArray(index.hits) ? index.hits : []).find(function (item) { return item.id === openId })
        wantRef.current = found ? found.id : openId
        fetch(API + '/events?scope=' + scope + mergeQS + '&date=' + encodeURIComponent(day) + '&id=' + encodeURIComponent(openId), { signal: controller.signal })
          .then(function (response) { return response.json() })
          .then(function (json) {
            if (controller.signal.aborted) return
            if (!json || !json.ok) { setDetail({ ok: false, error: (json && json.error) === 'no such event' ? '这条来源现在读不到了。' : '来源读取失败。' }); return }
            setDetail({ ok: true, source: json.source })
          })
          .catch(function () { if (!controller.signal.aborted) setDetail({ ok: false, error: '来源读取失败。' }) })
        return function () { controller.abort() }
      }, [props.open, day, openId, scope])

      // 日结正文：self 现算并落盘、her 合并现算不落盘——和以前一模一样
      useEffect(function () {
        if (!props.open || tab !== 'digest' || !day) return
        var controller = new AbortController()
        setBusy(true); setError('')
        var url = API + '/digest?scope=' + scope + mergeQS + '&date=' + encodeURIComponent(day)
          + '&generate=1'
        fetch(url, { signal: controller.signal })
          .then(function (response) { return response.json() })
          .then(function (json) {
            if (controller.signal.aborted) return
            setBusy(false)
            if (!json || !json.ok) { setDigest({ status: 'error', text: '', error: (json && json.error) || '读取失败' }); return }
            setDigest(json)
          })
          .catch(function () {
            if (!controller.signal.aborted) { setBusy(false); setError('这天的日结读取失败。') }
          })
        return function () { controller.abort() }
      }, [props.open, tab, day, scope])

      // 起笔：打开、点重播才描；换标签、换日期、搜索都不重播（照预览稿的规矩）
      useLayoutEffect(function () {
        if (!props.open) return
        var card = cardRef.current
        if (!card) return
        var cancelled = false
        var run = null
        // 类名先落到 DOM 上，再开始画：中间不能有一帧显示成「完成态」。
        // 落笔是同步的（预览稿窗口打开时就是在这个任务里开始计时），不再多等一帧。
        setTracing(true)
        inkClass(card, true)
        run = createWindowInk(card, {
          onDone: function () {
            if (cancelled) return
            inkClass(card, false)
            setTracing(false)
            inkRef.current = null
          },
        })
        if (!run) { inkClass(card, false); setTracing(false); return }
        inkRef.current = run
        return function () {
          cancelled = true
          if (run) run.stop()
          inkRef.current = null
          inkClass(card, false)
        }
      }, [props.open, props.playToken])

      // 条目晚到：接着那趟起笔往下勾（时间轴对齐到开场 285ms），已经收尾了就安静显示
      useEffect(function () {
        if (!props.open || tab !== 'events') return
        var run = inkRef.current
        if (!run) return
        var elapsed = (window.performance && performance.now ? performance.now() : Date.now()) - run.startedAt
        run.addRows(Math.max(0, 285 - elapsed))
      }, [props.open, tab, index])

      // 单条展开：只把刚展开的那块勾一下（约 680ms）；外框重画就成了「整个窗在重播」
      useDetailInk(!!props.open && !!openId && !!(detail && detail.ok), cardRef, detailRef, openId || '')

      useEffect(function () {
        if (props.open && closeRef.current) closeRef.current.focus({ preventScroll: true })
      }, [props.open])

      function escape(event) {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault(); event.stopPropagation()
        props.onClose()
      }

      function pickDay(key) {
        if (key === day) return
        setDay(key); setOpenId(''); setDetail(null); setIndex(null); setDigest(null); setError('')
      }

      function submitSearch(event) {
        event.preventDefault()
        var next = query.trim()
        setOpenId(''); setDetail(null); setIndex(null)
        setApplied(next)
      }

      function toggleRow(id) {
        if (openId === id) { setOpenId(''); setDetail(null); return }
        setOpenId(id); setDetail(null)
      }

      if (!props.open) return null

      var rows = index && Array.isArray(index.hits) ? index.hits : null
      var lines = digest && digest.status === 'ok' ? String(digest.text || '').split('\n') : []
      var note = ''
      if (error) note = error
      else if (busy) note = tab === 'events' ? '正在读取这一天…' : '正在整理这天…'
      else if (tab === 'events' && index && !rows.length) note = applied ? '这一天没有匹配的事件。' : '这一天没有可检索的事件。'
      else if (tab === 'digest' && digest && digest.status === 'empty') note = '这天没有记录。'
      else if (tab === 'digest' && digest && digest.status === 'error') note = '这天的日结没生成成功：' + (digest.error || '未知原因')
      else if (tab === 'digest' && digest && digest.status === 'not_generated') note = '这天还没生成日结。'

      // 脚注：一行固定的统计，和预览稿一样永远坐在底边那条线上
      var foot = ''
      if (tab === 'events' && index) {
        foot = applied
          ? '命中 ' + (rows ? rows.length : 0) + ' 条 / 这天共 ' + index.total + ' 条'
          : '这天共 ' + index.total + ' 条可检索事件'
      } else if (tab === 'digest' && digest && digest.atoms) {
        foot = '这天共 ' + digest.atoms + ' 条记事'
      }

      return h('aside', {
        key: 'event-sheet', ref: cardRef,
        className: 'ms-card ms-day-sheet ms-event-sheet' + (tracing ? ' is-window-tracing' : ''),
        'aria-label': withIndex ? '事件检索' : '日结', onKeyDown: escape,
      },
        h('header', { className: 'ms-event-head-bar', 'data-ink': 'head' },
          h('button', { type: 'button', className: 'ms-card-close', ref: closeRef, 'aria-label': withIndex ? '关闭事件检索' : '关闭日结', onClick: props.onClose }, '\u00d7'),
          h('div', { className: 'ms-kicker' }, 'PLATE / 04'),
          h('h2', { className: 'ms-card-title' }, withIndex ? (tab === 'events' ? '事件检索' : '日结') : '日结')),
        h('div', { className: 'ms-event-controls', 'data-ink': 'controls' },
        withIndex ? h('div', { className: 'ms-event-tabs', role: 'group', 'aria-label': '检索视图' },
          SHEET_TABS.map(function (item) {
            return h('button', {
              key: item.id, type: 'button',
              className: tab === item.id ? 'is-on' : undefined,
              'aria-pressed': tab === item.id,
              onClick: function () { if (tab !== item.id) { setTab(item.id); setError('') } },
            }, item.label)
          })) : null,
        h('div', { className: 'ms-day-chips ms-event-chips', 'aria-label': '有记录的日子' },
          days == null ? h('span', { className: 'ms-day-note' }, '正在读日期…')
            : !days.length ? h('span', { className: 'ms-day-note' }, '还没有可看的日子')
            : days.map(function (key) {
              return h('button', {
                key: key, type: 'button',
                className: day === key ? 'm-chip is-on' : 'm-chip',
                'aria-pressed': day === key,
                onClick: function () { pickDay(key) },
              }, key.slice(5))
            })),
        tab === 'events' && withIndex ? h('form', { className: 'ms-event-search', onSubmit: submitSearch, role: 'search' },
          h('label', { className: 'ms-event-field' }, h('span', { className: 'ms-sr' }, '搜索这一天的事件'),
            h('input', {
              type: 'search', value: query, maxLength: 60, placeholder: '搜这一天的标题、摘要、关键词',
              onInput: function (event) { setQuery(event.target.value) },
            })),
          h('button', { type: 'submit' }, '搜')) : null),
        h('div', { className: 'ms-event-body' },
        note ? h('p', { className: 'ms-day-note', 'data-ink': 'body', role: 'status' }, note) : null,
        tab === 'events' && rows && rows.length ? h('ol', { className: 'ms-event-list' },
          rows.map(function (item) {
            var open = openId === item.id
            return h('li', { key: item.id, className: open ? 'ms-event-row is-open' : 'ms-event-row' },
              h('button', {
                type: 'button', className: 'ms-event-head', 'aria-expanded': open,
                onClick: function () { toggleRow(item.id) },
              },
                h('span', { className: 'ms-event-time' }, item.time || '--:--'),
                h('span', { className: 'ms-event-title' }, item.title || '（无题）'),
                h('span', { className: 'ms-event-mark', 'aria-hidden': true }, open ? '\u2212' : '+')),
              item.gist && !open ? h('p', { className: 'ms-event-gist' }, item.gist) : null,
              open ? h('div', { className: 'ms-event-detail', ref: detailRef },
                !detail ? h('span', { className: 'ms-event-note' }, '正在读来源…')
                  : !detail.ok ? h('span', { className: 'ms-event-note' }, detail.error || '来源读取失败。')
                  : !detail.source ? h('span', { className: 'ms-event-note' }, '这条的来源现在读不到了（可能已经遗忘或收回授权）。')
                  : h(React.Fragment, null,
                    h('span', { className: 'ms-event-tag' },
                      sourceLabel(detail.source) + ' · ' + (KIND_LABEL[detail.source.kind] || '记忆') + ' · ' + fmtTime(detail.source.when)),
                    h('span', null, detail.source.text + (detail.source.truncated ? ' …' : '')))) : null)
          })) : null,
        tab === 'digest' && lines.length ? h('div', { className: 'ms-day-text', 'data-ink': 'body' }, lines.map(function (line, i) {
          var text = String(line || '')
          if (!text.trim()) return null
          if (text.indexOf('### ') === 0) return h('h3', { key: i }, text.slice(4))
          if (text.indexOf('## ') === 0) return h('h3', { key: i, className: 'ms-day-head' }, text.slice(3))
          if (text.indexOf('- ') === 0) return h('p', { key: i, className: 'ms-day-item' }, text.slice(2))
          if (text.indexOf('> ') === 0) return h('p', { key: i, className: 'ms-day-foot' }, text.slice(2))
          return h('p', { key: i }, text)
        })) : null),
        foot ? h('footer', { className: 'ms-event-foot', 'data-ink': 'foot' }, foot) : null
      )
    }

    /**
     * 旧日档案：超过 130 天的记录不在主图上，只能从这里显式进来。
     *
     * 规矩（方案 §4）：入口看得到、但读到的是**降级投影**——后端只给到「残影」
     * （level ≤ 3），不给原文；看一眼不续命，只有「恢复」才把它拉回安全区。
     * 所以这里不画轨道、不做统计图，只列清单 + 读一条。
     */
    function ArchiveSheet(props) {
      var scope = props.scope
      var [items, setItems] = useState(null)
      var [error, setError] = useState('')
      var [open, setOpen] = useState(null)
      var [busy, setBusy] = useState('')
      var [tracing, cardRef] = useWindowInk(props.open, props.playToken)
      var residueRef = useRef(null)
      var closeRef = useRef(null)

      function load() {
        setError('')
        fetch(API + '/graph?scope=' + scope + '&archive=1&archiveOnly=1&refresh=1')
          .then(function (response) { return response.json() })
          .then(function (json) {
            if (!json || !json.ok) { setError('旧日档案读取失败。'); setItems([]); return }
            setItems(Array.isArray(json.archivePlanets) ? json.archivePlanets : [])
          })
          .catch(function () { setError('旧日档案读取失败。'); setItems([]) })
      }

      useEffect(function () {
        if (!props.open) return
        setItems(null); setOpen(null); load()
      }, [props.open, scope])

      useEffect(function () {
        if (props.open && closeRef.current) closeRef.current.focus({ preventScroll: true })
      }, [props.open])

      function escape(event) {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault(); event.stopPropagation()
        if (open) setOpen(null)
        else props.onClose()
      }

      // 「恢复」= 显式检索一次，把锚点推到今天；这是唯一会让档案回到安全区的动作。
      function revive(item) {
        setBusy(item.id)
        fetch(API + '/touch?scope=' + scope, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: item.id, kind: 'manual' }),
        }).then(function (response) { return response.json() }).then(function (json) {
          setBusy('')
          if (!json || !json.ok) { setError('恢复没成功，可以稍后再试。'); return }
          load()
          if (props.onToast) props.onToast('已把这条拉回安全区。')
        }).catch(function () { setBusy(''); setError('恢复没成功，可以稍后再试。') })
      }

      if (!props.open) return null

      var list = items || []
      var note = ''
      if (error) note = error
      else if (items == null) note = '正在读旧日档案…'
      else if (!list.length) note = '还没有超过 130 天的记录。'

      // 展开一条残影：只勾这一块，整窗不重播
      useDetailInk(!!props.open && !!open, cardRef, residueRef, open ? open.id : '')

      return h('aside', { key: 'archive-sheet', ref: cardRef, className: 'ms-card ms-day-sheet' + (tracing ? ' is-window-tracing' : ''), 'aria-label': '旧日档案', onKeyDown: escape },
        h('header', { className: 'ms-event-head-bar', 'data-ink': 'head' },
        h('button', { type: 'button', className: 'ms-card-close', ref: closeRef, 'aria-label': '关闭旧日档案', onClick: props.onClose }, '\u00d7'),
        h('div', { className: 'ms-kicker' }, 'PLATE / 05'),
        h('h2', { className: 'ms-card-title' }, '旧日档案')),
        h('p', { className: 'ms-day-note', 'data-ink': 'body' }, '超过 130 天的记录不画在主图上。这里能查到它们，但读到的只是残影；看一眼不续命，点「恢复」才会回到安全区。'),
        note ? h('p', { className: 'ms-day-note', 'data-ink': 'body', role: 'status' }, note) : null,
        list.length ? h('div', { className: 'ms-archive-items', 'data-ink': 'body' }, list.map(function (item) {
          return h('button', {
            key: item.id, type: 'button', className: 'ms-core-item',
            onClick: function () { setOpen(item) },
          },
            h('span', { className: 'ms-core-name' }, item.title || '（无题）'),
            h('small', { className: 'ms-core-date' }, (KIND_LABEL[item.kind] || '记忆') + ' / ' + Math.round(Number(item.ageDays) || 0) + ' 天前'))
        })) : null,
        open ? h('div', { className: 'ms-day-text', ref: residueRef, role: 'dialog', 'aria-label': '档案残影' },
          h('h3', { className: 'ms-day-head' }, (open.title || '（无题）')),
          h('p', { className: 'ms-day-note' }, (KIND_LABEL[open.kind] || '记忆') + ' · ' + Math.round(Number(open.ageDays) || 0) + ' 天前 · 只到' + (open.levelName || '残影')),
          h('p', null, open.text || '（这条已经简化到看不清了）'),
          h('div', { className: 'ms-day-chips' },
            h('button', { type: 'button', className: 'ms-btn', disabled: busy === open.id, onClick: function () { revive(open) } }, busy === open.id ? '正在恢复…' : '恢复'),
            h('button', { type: 'button', className: 'ms-btn', onClick: function () { setOpen(null) } }, '收起'))) : null)
    }

    /**
     * 知识区：独立的测绘视图，不占星图那几条轨道。
     *
     * 岛屿只是主题筛选器——点岛收窄范围，搜索词与岛屿取交集，不做第二份数据库。
     * 结果里的标题、命中片段、版本都来自后端授权投影；要全文就按 docId + version
     * 再读一次（分页），绝不把整个库先拉到前端再筛。
     */
    var KB_ISLANDS = [
      { id: 'ops', no: '01', name: '运行规程', en: 'OPERATIONS', x: 59.0, y: 36.1 },
      { id: 'index', no: '02', name: '记忆索引', en: 'INDEX', x: 37.6, y: 59.5 },
      { id: 'ui', no: '03', name: '界面规范', en: 'INTERFACE', x: 71.9, y: 53.3 },
      { id: 'decisions', no: '04', name: '项目结论', en: 'DECISIONS', x: 56.3, y: 73.0 },
    ]
    var HISTORY_PAGE_SIZE = 30        // 历史记忆每页条数
    var DOC_PAGE_CHARS = 8000         // 知识正文每页字数（服务端上限 20000）
    var ARCHIVE_PAGE_SIZE = 30        // 归档每页条数（服务端默认 30，上限 60）

    /**
     * 分页条。一页一页翻太慢，所以直接摆页码：首末页永远在，当前页前后各一页，
     * 中间折成省略号，窄面板里最多七个格子。
     *
     * 只改 offset，不改别的筛选条件——跳页不该悄悄清掉搜索词或切走视图。
     */
    function Pager(props) {
      var total = Number(props.total) || 0
      var size = Math.max(1, Number(props.size) || 1)
      var pages = Math.max(1, Math.ceil(total / size))
      if (pages < 2) return null
      var offset = Math.max(0, Number(props.offset) || 0)
      var index = Math.min(pages - 1, Math.floor(offset / size))
      var wanted = [0, index - 1, index, index + 1, pages - 1]
      // 贴着两端时补一个邻居，免得「1 2 … 10」看起来像漏了第 3 页。
      if (index === 0 && pages > 3) wanted.push(2)
      if (index === pages - 1 && pages > 3) wanted.push(pages - 3)
      var marks = []
      for (var i = 0; i < wanted.length; i++) {
        var page = wanted[i]
        if (page >= 0 && page < pages && marks.indexOf(page) < 0) marks.push(page)
      }
      marks.sort(function (a, b) { return a - b })
      function go(target) { return function () { props.onGo(target * size) } }
      function cell(page) {
        var current = page === index
        return h('button', {
          key: 'pg' + page, type: 'button', className: current ? 'ms-kb-page is-on' : 'ms-kb-page',
          'aria-current': current ? 'page' : undefined,
          'aria-label': '第 ' + (page + 1) + ' 页' + (current ? '（当前）' : ''),
          disabled: props.busy === true || current,
          onClick: go(page),
        }, String(page + 1))
      }
      var cells = []
      for (var m = 0; m < marks.length; m++) {
        if (m && marks[m] - marks[m - 1] > 1) cells.push(h('span', { key: 'gap' + marks[m], className: 'ms-kb-gap', 'aria-hidden': 'true' }, '\u2026'))
        cells.push(cell(marks[m]))
      }
      return h('nav', { className: 'ms-kb-pages', 'aria-label': props.label || '分页' },
        h('button', { type: 'button', className: 'ms-kb-page', disabled: props.busy === true || index <= 0, 'aria-label': '上一页', onClick: go(index - 1) }, '上一页'),
        cells,
        h('button', { type: 'button', className: 'ms-kb-page', disabled: props.busy === true || index >= pages - 1, 'aria-label': '下一页', onClick: go(index + 1) }, '下一页'))
    }

    function HistoryArchive(props) {
      var scope = props.scope
      var held = props.held === true
      var [query, setQuery] = useState('')
      var [request, setRequest] = useState({ q: '', offset: 0 })
      var [result, setResult] = useState(null)
      var input = useRef(null)

      useEffect(function () {
        if (input.current) input.current.focus({ preventScroll: true })
      }, [])
      useEffect(function () {
        var controller = new AbortController()
        var endpoint = held ? '/history/held?offset=' + request.offset : '/history?scope=' + encodeURIComponent(scope) + '&q=' + encodeURIComponent(request.q) + '&offset=' + request.offset + '&limit=' + HISTORY_PAGE_SIZE
        fetch(API + endpoint, { signal: controller.signal, cache: 'no-store' })
          .then(function (response) { if (!response.ok) throw Object.assign(new Error('history lookup failed'), { status: response.status }); return response.json() })
          .then(function (page) {
            if (!page || !Array.isArray(page.items) || !Number.isSafeInteger(page.total) || page.total < 0 || page.offset !== request.offset) throw new Error('invalid history page')
            if (!controller.signal.aborted) setResult({ request: request, scope: scope, page: page })
          })
          .catch(function (error) { if (!controller.signal.aborted) setResult({ request: request, scope: scope, error: true, unavailable: error && error.status === 404 }) })
        return function () { controller.abort() }
      }, [scope, request])

      var current = result && result.request === request && result.scope === scope ? result : null
      var page = current && current.page
      function load(q, offset) { setRequest({ q: q, offset: offset }) }
      function control(label, onClick) { return h('button', { type: 'button', className: 'ms-btn', onClick: onClick }, label) }
      return h('section', { className: 'ms-kb-list', 'aria-label': '历史记忆' },
        h('div', { className: 'ms-kb-sum' }, h('strong', null, held ? '备份待恢复' : '历史记忆'), h('span', null, '仅桌面所有者可见 · 索引，不是完整会话')),
        h('p', { className: 'ms-kb-footnote' }, held ? '仅展示隔离备份的分类信息，隐藏原文。来源待核实，暂不导入或发往 QQ。' : '可按关键词或日期检索。摘要不是逐字引语；记录日期不等于事件日期。'),
        held ? null : h('form', { className: 'ms-kb-bar', onSubmit: function (event) { event.preventDefault(); load(query.trim(), 0) } },
          h('label', { className: 'ms-kb-search' }, h('span', { className: 'ms-sr' }, '搜索历史记忆'),
            h('input', { ref: input, type: 'search', value: query, maxLength: 160, placeholder: '关键词或日期，例如 10月28日', onInput: function (event) { setQuery(event.target.value) } })),
          h('button', { type: 'submit', className: 'ms-btn' }, '搜索历史')),
        h('div', { 'aria-busy': !current },
          !current ? h('p', { className: 'ms-kb-note', role: 'status' }, '正在检索历史记忆…') : null,
          current && current.error ? h('div', { className: 'ms-kb-sum' }, h('p', { className: 'ms-kb-note', role: 'status' }, held ? (current.unavailable ? '备份待恢复索引未启用。' : '备份待恢复索引无法读取。') : (current.unavailable ? '当前 DSH 服务尚未加载历史记忆接口。' : '历史记忆读取失败。')), control('重试', function () { load(request.q, request.offset) })) : null,
          page ? h('p', { className: 'ms-kb-note', role: 'status' }, page.items.length ? '第 ' + (page.offset + 1) + '–' + (page.offset + page.items.length) + ' 条 / 共 ' + page.total + ' 条' : '这一页没有匹配的历史记忆。') : null,
          page ? page.items.map(function (item, i) {
            if (held) return h('article', { key: i, className: 'ms-kb-doc' },
              h('strong', { className: 'ms-kb-doc-head' }, '未确认聊天来源'),
              h('p', { className: 'ms-kb-doc-meta' }, '原归属：' + (item.originalScope === 'her' ? '桥接侧（具体私聊或群聊待核实）' : '未知') + ' · 类型：' + (KIND_LABEL[item.kind] || item.kind)),
              h('p', { className: 'ms-kb-footnote' }, item.eventAt ? '事件日期：' + new Date(item.eventAt).toLocaleDateString('zh-CN') : '事件日期未知'))
            var date = item.date || '日期未知'
            var basis = item.dateBasis === 'event' ? '事件日期' : item.dateBasis === 'recorded' ? '记录日期' : '日期依据未知'
            return h('article', { key: item.id, className: 'ms-kb-doc' },
              h('strong', { className: 'ms-kb-doc-head' }, item.title || '未命名记录'),
              h('p', { className: 'ms-kb-doc-meta' }, basis + '：' + date + ' · ' + (item.speakerStatus === 'unverified' ? '说话人：未知（未核验）' : '说话人：未知') + (item.kind ? ' · 类型：' + (KIND_LABEL[item.kind] || item.kind) : '')),
              item.excerpt ? h('p', { className: 'ms-kb-footnote' }, item.excerpt) : null)
          }) : null,
          page && page.total > page.items.length ? h(Pager, {
            total: page.total, size: HISTORY_PAGE_SIZE, offset: page.offset,
            label: '历史分页', onGo: function (next) { load(request.q, next) },
          }) : null))
    }

    /**
     * 归档对话：读的是桌面归档（/desktop-archive），不是记忆索引。
     * 和历史记忆的区别：历史记忆是记忆库里的一条条记录；归档是原样保存的回合，
     * 不合并、不摘要、不改写，只在桌面、只在所有者身份下可读。
     * 事件候选是「候选」，不是已确认的事件 —— 分类可以有误，引用指向原话。
     */
    var ARCHIVE_SPEAKERS = { owner: '本人', dad: '桌面助手', fish: '桥接助手', other: '其他', unknown: '未知' }
    var ARCHIVE_TOPICS = { life: '生活', project: '项目', decision: '决定', todo: '待办', unclassified: '未分类' }
    var ARCHIVE_ERRORS = {
      stale: '档案已经变了，回到第一页重新读。',
      'not-found': '这条对话已经读不到了。',
      denied: '现在没有读这份档案的权限。',
      unauthenticated: '还没通过桌面身份验证。',
      invalid: '读取参数不对。',
      unavailable: '档案暂时读不到。'
    }

    function ArchiveHistory(props) {
      var source = props.source
      var [list, setList] = useState({ mode: 'dialogue', query: '', day: '', speaker: '', offset: 0, trail: [] })
      var [detail, setDetail] = useState(null)
      var [page, setPage] = useState(null)
      var [error, setError] = useState('')
      var [busy, setBusy] = useState(true)
      var [query, setQuery] = useState('')
      var docRef = useRef(null)

      var view = detail || list
      var reading = !!detail
      var key = JSON.stringify(view)

      // 展开一条归档（「对话正文」那块）也是点开才出现的小窗：描边、错峰、然后淡掉。
      // 它长在知识群岛那张卡里，所以卡片用外面传进来的 cardRef——坐标系必须和整窗一致。
      useDetailInk(!!props.cardRef && !!reading && !busy && !error && !!page && !!page.item,
        props.cardRef, docRef, detail ? String(detail.id || '') : '')

      useEffect(function () {
        var controller = new AbortController()
        setBusy(true)
        setError('')
        var params = { source: source, mode: view.mode, offset: view.offset, limit: ARCHIVE_PAGE_SIZE }
        if (view.mode === 'read') params.id = view.id
        else {
          if (view.query) params.query = view.query
          if (view.day) params.day = view.day
          if (view.speaker) params.speaker = view.speaker
        }
        // 翻页必须带上上一页给的 revision，档案变了就明确报 stale，绝不悄悄换一页内容。
        if (view.version) params.version = view.version
        var search = Object.keys(params).map(function (k) { return k + '=' + encodeURIComponent(params[k]) }).join('&')
        fetch(API + '/desktop-archive?' + search, { signal: controller.signal, cache: 'no-store', credentials: 'same-origin' })
          .then(function (response) { return response.json() })
          .then(function (body) {
            if (controller.signal.aborted) return
            if (!body || body.status !== 'ok') {
              setError(ARCHIVE_ERRORS[body && body.status] || ARCHIVE_ERRORS.unavailable)
              setPage(null)
            } else setPage(body)
          })
          .catch(function () {
            if (!controller.signal.aborted) { setError(ARCHIVE_ERRORS.unavailable); setPage(null) }
          })
          .then(function () { if (!controller.signal.aborted) setBusy(false) })
        return function () { controller.abort() }
      }, [key])

      function go(patch, next) { setList(Object.assign({}, list, patch, next || {})) }
      function step(offset, trail, version) {
        var base = Object.assign({}, view, { offset: offset, trail: trail })
        if (version) base.version = version
        else delete base.version
        ;(detail ? setDetail : setList)(base)
      }
      var nextOffset = page && Number.isSafeInteger(page.nextOffset) ? page.nextOffset : null
      var canNext = nextOffset !== null

      return h('section', { className: 'ms-kb-list', 'aria-label': '归档对话' },
        h('div', { className: 'ms-kb-sum' }, h('strong', null, '归档对话'), h('span', null, '仅桌面可见 · 只读 · 原样保存')),
        reading ? h('div', { className: 'ms-kb-doc-head' },
          h('h3', { tabIndex: -1 }, '对话正文'),
          h('button', { type: 'button', className: 'ms-btn', onClick: function () { setDetail(null) } }, '返回列表')) :
          h('nav', { className: 'ms-kb-meta', 'aria-label': '归档视图' },
            h('button', { type: 'button', className: 'ms-btn', 'aria-pressed': list.mode === 'dialogue',
              onClick: function () { if (list.mode !== 'dialogue') go({ mode: 'dialogue', offset: 0, trail: [] }) } }, '历史对话'),
            h('button', { type: 'button', className: 'ms-btn', 'aria-pressed': list.mode === 'events',
              onClick: function () { if (list.mode !== 'events') go({ mode: 'events', offset: 0, trail: [] }) } }, '事件候选')),
        !reading && list.mode === 'dialogue' ? h('form', { className: 'ms-kb-bar', onSubmit: function (event) { event.preventDefault(); go({ query: query.trim(), offset: 0, trail: [] }) } },
          h('label', { className: 'ms-kb-search' }, h('span', { className: 'ms-sr' }, '搜索归档对话'),
            h('input', { type: 'search', value: query, maxLength: 160, placeholder: '关键词，例如 买房', onInput: function (event) { setQuery(event.target.value) } })),
          h('button', { type: 'submit', className: 'ms-btn' }, '搜索')) : null,
        list.mode === 'events' && !reading ? h('p', { className: 'ms-kb-footnote' }, '分类是候选，不代表事件已确认。可以打开引用看原话。') : null,
        busy ? h('p', { className: 'ms-kb-note', role: 'status' }, '正在读取归档…') : null,
        !busy && error ? h('div', null,
          h('p', { className: 'ms-kb-note', role: 'alert' }, error),
          h('button', { type: 'button', className: 'ms-btn', onClick: function () { step(0, [], null) } }, '从第一页重新读')) : null,
        !busy && !error && page ? h('div', null,
          reading ? h('article', { className: 'ms-kb-doc', ref: docRef },
            h('p', { className: 'ms-kb-doc-meta' }, (page.item && page.item.day ? page.item.day : '日期未知') + ' · '
              + (ARCHIVE_SPEAKERS[page.item && page.item.speaker] || '未知') + ' · 原样保存的回合'),
            h('div', { className: 'ms-kb-doc-body' }, page.item && page.item.text === null ? '这条对话没有文字。'
              : (page.item && page.item.text) || '这条对话没有文字。')) :
            (page.items && page.items.length ? h('p', { className: 'ms-kb-note', role: 'status' },
              '第 ' + (view.offset + 1) + '–' + (view.offset + page.items.length) + ' 条 / 共 ' + page.total + ' 条') :
              h('p', { className: 'ms-kb-note', role: 'status' }, list.mode === 'events' ? '没有事件候选。' : '没有匹配的对话。')),
          !reading && page.items && page.items.length ? page.items.map(function (item, i) {
            if (list.mode === 'events') return h('article', { key: i, className: 'ms-kb-doc' },
              h('strong', { className: 'ms-kb-doc-head' }, (ARCHIVE_TOPICS[item.topic] || '未分类') + ' · 候选'),
              h('div', { className: 'ms-kb-meta' }, (item.refs || []).map(function (ref, n) {
                return h('button', { key: ref, type: 'button', className: 'ms-btn',
                  onClick: function () { setDetail({ mode: 'read', id: ref, offset: 0, trail: [] }) } }, '看引用 ' + (n + 1))
              })))
            return h('article', { key: item.id, className: 'ms-kb-doc' },
              h('p', { className: 'ms-kb-doc-meta' }, (item.day || '日期未知') + ' · ' + (ARCHIVE_SPEAKERS[item.speaker] || '未知')),
              h('p', { className: 'ms-kb-footnote' }, item.excerpt === null ? '正文读不到（原记录没有文字）。' : item.excerpt),
              h('button', { type: 'button', className: 'ms-btn',
                onClick: function () { setDetail({ mode: 'read', id: item.id, offset: 0, trail: [] }) } }, '看正文'))
          }) : null) : null,
        !busy && !error && page && !reading ? h('div', null,
          h('nav', { className: 'ms-kb-doc-head', 'aria-label': '归档翻页' },
            h('button', { type: 'button', className: 'ms-btn', disabled: !view.trail.length,
              onClick: function () { step(view.trail[view.trail.length - 1], view.trail.slice(0, -1), page.version) } }, '上一页'),
            h('button', { type: 'button', className: 'ms-btn', disabled: !canNext,
              onClick: function () { step(nextOffset, view.trail.concat([view.offset]), page.version) } }, '下一页')),
          // 归档还按 nextOffset 翻，页码只用来跳远页：两者并存，跳页时把当前页记进轨迹。
          Number.isSafeInteger(page.total) && page.total > ARCHIVE_PAGE_SIZE ? h(Pager, {
            total: page.total, size: ARCHIVE_PAGE_SIZE, offset: view.offset, busy: busy, label: '归档跳页',
            onGo: function (next) { step(next, view.trail.concat([view.offset]), page.version) },
          }) : null) : null)
    }

    function KnowledgeIslands(props) {
      var scope = props.scope
      var [historyView, setHistoryView] = useState(false)
      var canViewHistory = props.desktop === true && !props.chatKey && (scope === 'self' || scope === 'her')
      var showArchive = canViewHistory && historyView === 'archive'
      var showHistory = canViewHistory && (historyView === true || historyView === 'held')
      var showHeld = canViewHistory && historyView === 'held'
      var [query, setQuery] = useState('')
      var [submitted, setSubmitted] = useState('')
      var [topic, setTopic] = useState('all')
      var [hits, setHits] = useState(null)
      var [error, setError] = useState('')
      var [pending, setPending] = useState(false)
      var [docOpen, setDocOpen] = useState(null)
      var [docError, setDocError] = useState('')
      var docRequest = useRef(null)
      var inputRef = useRef(null)
      var listRequest = useRef(null)
      var mutation = useRef(null)
      var [filter, setFilter] = useState('all')
      var [editor, setEditor] = useState(null)
      var [versionInput, setVersionInput] = useState('')
      var [problem, setProblem] = useState('')
      var [notice, setNotice] = useState('')
      var [busy, setBusy] = useState(false)
      var [shareStatus, setShareStatus] = useState(null)
      var panelFocus = useRef(null)
      var returnFocus = useRef(null)
      var [tracing, cardRef] = useWindowInk(props.open, props.playToken)
      var docRef = useRef(null)
      var chat = props.chatKey || ''
      var canManage = scope === 'self' && !chat
      // 打开全文时只勾那一块；整窗已经画完了，不要再把外框重描一遍
      useDetailInk(!!props.open && !!docOpen && !editor, cardRef, docRef,
        docOpen ? (String(docOpen.id || '') + ':' + String(docOpen.version || 0) + ':' + String(!!docOpen.loading)) : '')
      function endpoint(extra) {
        return API + '/knowledge?scope=' + scope + (chat ? '&chat=' + encodeURIComponent(chat) : '') + extra
      }

      useEffect(function () {
        if (!props.open) return
        setQuery(''); setFilter('all'); setEditor(null); setDocOpen(null); setNotice(''); setProblem(''); setBusy(false)
        search('', 'all')
        setShareStatus(null)
        var capability = new AbortController()
        if (canManage) fetch(API + '/knowledge/share?scope=self', { signal: capability.signal })
          .then(function (response) { if (!response.ok) throw new Error('share capability unavailable'); return response.json() })
          .then(function (json) { if (!capability.signal.aborted) setShareStatus({ available: json.ok === true && json.available === true, reason: json.ok === true && typeof json.reason === 'string' ? json.reason : '' }) })
          .catch(function () { if (!capability.signal.aborted) setShareStatus({ available: false }) })
        return function () {
          capability.abort()
          if (listRequest.current) listRequest.current.abort()
          if (mutation.current) mutation.current.abort()
          mutation.current = null
        }
      }, [props.open, scope, chat])

      useEffect(function () {
        if (props.open && inputRef.current) inputRef.current.focus({ preventScroll: true })
      }, [props.open])

      function search(text, nextTopic) {
        var word = String(text == null ? query : text)
        var tk = nextTopic == null ? topic : nextTopic
        closeDoc()
        if (listRequest.current) listRequest.current.abort()
        var controller = new AbortController()
        listRequest.current = controller
        setPending(true); setError(''); setHits(null); setSubmitted(word); setTopic(tk)
        var extra = (word.trim() ? '&mode=search&limit=100&q=' + encodeURIComponent(word) : '&mode=list&limit=200') + (tk !== 'all' ? '&topic=' + encodeURIComponent(tk) : '')
        fetch(endpoint(extra), { signal: controller.signal })
          .then(function (response) { if (!response.ok) throw new Error('knowledge lookup failed'); return response.json() })
          .then(function (json) {
            if (controller.signal.aborted) return
            if (!json || !json.ok) throw new Error('knowledge lookup failed')
            setPending(false)
            setHits(json.hits || (json.docs || []).map(function (doc) { return { doc: doc, version: doc.version, excerpt: '' } }))
          })
          .catch(function () { if (!controller.signal.aborted) { setPending(false); setError('知识区读取失败，可以重试。') } })
      }

      function cancelDocRequest() {
        if (docRequest.current) docRequest.current.abort()
        docRequest.current = null
      }
      useEffect(function () { return cancelDocRequest }, [scope, chat, props.open])

      function closeDoc() {
        cancelDocRequest()
        setDocOpen(null)
        setDocError('')
      }

      function fetchDocPage(doc, version, offset, signal) {
        return fetch(endpoint('&mode=read&doc=' + encodeURIComponent(doc) + (version == null ? '' : '&version=' + encodeURIComponent(version)) + '&offset=' + offset + '&chars=' + DOC_PAGE_CHARS), { signal: signal })
          .then(function (response) {
            if (!response.ok) throw Object.assign(new Error('document read failed'), { status: response.status })
            return response.json()
          }).then(function (json) {
            var page = json && json.ok && json.doc
            var hasCursor = page && Number.isInteger(page.requestedOffset)
            if (!page || page.id !== doc || !Number.isSafeInteger(page.version) || (version != null && page.version !== version) || (hasCursor ? page.requestedOffset : page.offset) !== offset || typeof page.text !== 'string' || (hasCursor && page.truncated && !(page.nextOffset > offset))) throw new Error('invalid document page')
            return page
          })
      }

      function readDocPage(item, offset) {
        cancelDocRequest()
        var controller = new AbortController()
        docRequest.current = controller
        setDocError('')
        setDocOpen(Object.assign({}, item, { targetOffset: offset, loading: true, failed: false }))
        fetchDocPage(item.doc.id, item.version, offset, controller.signal)
          .then(function (page) {
            if (controller.signal.aborted) return
            setVersionInput(String(page.version))
            setDocOpen({ doc: page, version: page.version, text: page.text, total: page.total, offset: page.offset, nextOffset: page.nextOffset, prevOffset: page.prevOffset, needsRestart: !Number.isInteger(page.requestedOffset) && page.truncated, loading: false })
          })
          .catch(function (err) {
            if (controller.signal.aborted) return
            setDocError(err.status === 404 || err.status === 409 ? '该版本不可读或已变更，请重读最新版。' : (typeof item.text === 'string' ? '这一页读取失败，原页面仍保留。' : '文档读取失败，可以重试。'))
            setDocOpen(Object.assign({}, item, { targetOffset: offset, loading: false, failed: true }))
          })
      }

      useEffect(function () {
        if (panelFocus.current) panelFocus.current.focus({ preventScroll: true })
        else if (returnFocus.current && returnFocus.current.isConnected) returnFocus.current.focus({ preventScroll: true })
      }, [!!docOpen, editor && editor.kind])

      function launch(kind) {
        setProblem(''); setNotice('')
        if (kind === 'new') {
          setEditor({ kind: 'edit', title: '', text: '', topic: topic === 'all' ? 'other' : topic, tags: '', aliases: '' })
          return
        }
        var doc = docOpen.doc
        if (kind === 'share') {
          if (doc.shared === true || (shareStatus && shareStatus.available)) setEditor({ kind: 'share', doc: doc, enabled: doc.shared !== true })
          return
        }
        cancelDocRequest()
        var controller = new AbortController()
        docRequest.current = controller
        setEditor({ kind: 'load' })
        var parts = []
        function load(offset) {
          return fetchDocPage(doc.id, doc.version, offset, controller.signal).then(function (page) {
            if (controller.signal.aborted) return
            if (page.revision !== doc.revision) throw Object.assign(new Error('revision changed'), { status: 409 })
            parts.push(page.text)
            if (page.nextOffset > offset && parts.length <= 30) return load(page.nextOffset)
            if (page.truncated || parts.join('').length !== page.total) throw new Error('incomplete document')
            setEditor({ kind: 'edit', doc: doc, title: doc.title, text: parts.join(''), topic: doc.topic || 'other', tags: (doc.tags || []).join('\n'), aliases: (doc.aliases || []).join('\n') })
          })
        }
        load(0).catch(function (err) {
          if (controller.signal.aborted) return
          setEditor(null)
          setProblem(err.status === 409 ? '版本或共享状态已变更，请重读最新版。' : '未能读完正文，未进入编辑。')
        })
      }

      function writeKnowledge(event) {
        event.preventDefault()
        if (!canManage || !editor || mutation.current) return
        var sharing = editor.kind === 'share'
        var doc = editor.doc
        function lines(text) { return text.split(/\r?\n/).map(function (line) { return line.trim() }).filter(Boolean) }
        var payload = sharing ? { version: doc.version, enabled: editor.enabled } : { title: editor.title, text: editor.text, topic: editor.topic, tags: lines(editor.tags), aliases: lines(editor.aliases) }
        if (doc) { payload.doc = doc.id; payload.expectedRevision = doc.revision }
        var controller = new AbortController()
        mutation.current = controller
        cancelDocRequest()
        setBusy(true); setProblem('')
        fetch(API + '/knowledge/' + (sharing ? 'share' : 'save') + '?scope=self', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: controller.signal,
        }).then(function (response) {
          if (!response.ok) throw Object.assign(new Error('write rejected'), { status: response.status })
          return response.json()
        }).then(function (json) {
          if (controller.signal.aborted) return
          if (!json || !json.ok) throw new Error('write not confirmed')
          setEditor(null)
          setNotice(sharing ? (editor.enabled ? '已共享到你的私聊。' : '已撤回共享。') : (json.unchanged ? '文档没有变化。' : '已保存，新的版本仅桌面可见。'))
          search(submitted, topic)
          if (inputRef.current) inputRef.current.focus({ preventScroll: true })
        }).catch(function (err) {
          if (controller.signal.aborted) return
          setProblem(err.status === 409 ? '版本或共享状态已变更，未覆盖。请保留草稿，取消后重读最新版。' : '操作未获确认，请重读最新版核对状态。')
        }).finally(function () {
          if (controller.signal.aborted) return
          mutation.current = null
          setBusy(false)
        })
      }

      function dismissEditor() {
        if (mutation.current) return
        cancelDocRequest()
        setEditor(null); setProblem('')
      }
      function dismissDoc() { closeDoc(); setProblem('') }
      function escape(event) {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault(); event.stopPropagation()
        if (mutation.current) return
        if (editor) dismissEditor()
        else if (docOpen) dismissDoc()
        else props.onClose()
      }

      if (!props.open) return null

      var list = (hits || []).filter(function (item) { return filter === 'all' || (item.doc.shared === true) === (filter === 'shared') })
      var doc = docOpen && docOpen.doc
      var latest = doc && (doc.latestVersion || doc.version)
      var history = doc && docOpen.version !== latest
      var editable = canManage && doc && !history && !docOpen.loading && !docOpen.failed && typeof doc.revision === 'string' && !!doc.revision && (!doc.scope || doc.scope === 'self') && !doc.chatKey
      function badge(shared) {
        return h('span', { className: 'ms-kb-badge' + (shared ? ' is-shared' : '') }, canManage ? (shared ? '已共享 · 私聊可见' : '仅桌面可见') : '桌面只读视图')
      }
      function pickVersion(event) {
        event.preventDefault()
        var ver = Number(versionInput)
        if (Number.isSafeInteger(ver) && ver >= 1 && ver <= latest) readDocPage({ doc: doc, version: ver }, 0)
      }
      function button(label, action, disabled, ref) { return h('button', { type: 'button', className: 'ms-btn', onClick: action, disabled: disabled, ref: ref }, label) }
      function field(key, label, multiline, max, required) {
        return h('label', null, label, h(multiline ? 'textarea' : 'input', { value: editor[key], maxLength: max, required: required, disabled: busy, rows: key === 'text' ? 9 : 2, onInput: function (event) {
          var update = {}; update[key] = event.target.value
          setEditor(function (previous) { return Object.assign({}, previous, update) })
        } }))
      }
      var topicName = topic === 'all' ? '全部岛屿' : ((KB_ISLANDS.filter(function (i) { return i.id === topic })[0] || {}).name || topic)
      var note = ''
      if (error) note = error
      else if (pending) note = '正在检索…'
      else if (hits && !list.length) note = submitted || topic !== 'all' || filter !== 'all' ? '没有匹配的知识，可以换个词或清除筛选。' : '知识区还是空的。'

      var map = h('div', { className: 'ms-kb-plate' },
        h('svg', { viewBox: '0 0 900 640', className: 'ms-kb-map', role: 'img', 'aria-label': '知识群岛：四座主题岛屿' },
          h('defs', null,
            h('pattern', { id: 'kb-grid', width: 24, height: 24, patternUnits: 'userSpaceOnUse' },
              h('path', { d: 'M24 0H0V24', stroke: '#c7d1d7', strokeWidth: 0.55, fill: 'none' })),
            h('pattern', { id: 'kb-major', width: 120, height: 120, patternUnits: 'userSpaceOnUse' },
              h('path', { d: 'M120 0H0V120', stroke: '#9eafc4', strokeWidth: 0.6, fill: 'none' })),
            h('pattern', { id: 'kb-hatch', width: 5, height: 5, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(35)' },
              h('path', { d: 'M0 0v5', stroke: '#92a9c8', strokeWidth: 0.8 })),
            h('path', { id: 'kb-a', d: 'M-96 3Q-104-16-87-29Q-78-39-60-42Q-48-59-25-56Q-6-64 9-52Q27-44 44-47Q65-43 66-28Q86-25 97-10Q112 9 89 26Q81 41 60 40Q42 53 18 43Q0 61-19 52Q-36 62-51 46Q-65 47-78 35Q-94 26-96 3Z' }),
            h('path', { id: 'kb-b', d: 'M-90 0Q-96-17-77-27Q-74-39-48-35Q-35-52-6-43Q10-49 21-35Q42-43 60-31Q72-23 74-11Q96-6 89 14Q79 31 55 31Q42 50 16 35Q-2 51-23 42Q-36 48-53 34Q-75 34-76 18Q-90 14-90 0Z' }),
            h('path', { id: 'kb-c', d: 'M-77 1Q-84-14-62-24Q-59-38-31-32Q-19-43-1-35Q20-39 34-28Q62-29 66-12Q84-2 75 14Q67 22 53 23Q38 41 19 34Q3 46-17 34Q-29 39-45 28Q-65 31-72 16Q-78 11-77 1Z' })),
          h('rect', { width: 900, height: 640, fill: '#f3f5ef' }),
          h('rect', { width: 900, height: 640, fill: 'url(#kb-grid)' }),
          h('rect', { width: 900, height: 640, fill: 'url(#kb-major)' }),
          [[531, 231, 0.82, 'a'], [338, 381, 0.78, 'b'], [647, 341, 0.85, 'c'], [507, 467, 0.92, 'b']].map(function (spec, index) {
            var island = KB_ISLANDS[index]
            var on = topic === island.id
            var dim = topic !== 'all' && !on
            return h('g', { key: island.id, transform: 'translate(' + spec[0] + ' ' + spec[1] + ') scale(' + spec[2] + ')', opacity: dim ? 0.42 : 1 },
              h('use', { href: '#' + spec[3], fill: on ? '#b4bfd9' : '#dce7ee', stroke: on ? '#203b85' : '#284cab', strokeWidth: 1.5 }),
              h('use', { href: '#' + spec[3], transform: 'scale(.78)', fill: '#ecf1ef', stroke: '#7e9bc1' }),
              h('use', { href: '#' + spec[3], transform: 'scale(.44)', fill: 'url(#kb-hatch)', stroke: '#7e9bc1' }))
          })),
        h('div', { className: 'ms-kb-pins', 'aria-label': '岛屿筛选' }, KB_ISLANDS.map(function (island) {
          var on = topic === island.id
          return h('button', {
            key: island.id, type: 'button',
            className: on ? 'ms-kb-pin is-on' : 'ms-kb-pin',
            style: { left: island.x + '%', top: island.y + '%' },
            'aria-pressed': on,
            'aria-label': (on ? '取消' : '只看') + island.name,
            title: island.name + '（点一下只看这类；再点一下取消）',
            onClick: function () { search(query, on ? 'all' : island.id) },
          }, island.no + ' / ' + island.name, on ? ' ✓' : '')
        })),
        h('p', { className: 'ms-kb-footnote' }, '按岛屿筛选主题。知识不会随记忆轨道消散。'))

      var results = h('div', { className: 'ms-kb-list', 'aria-label': '知识搜索结果', 'aria-busy': pending },
        h('div', { className: 'ms-kb-sum' }, h('strong', null, '文档索引 / ARCHIVE INDEX'), canManage ? button('新建文档', function (event) { returnFocus.current = event.currentTarget; launch('new') }) : null),
        h('p', { className: 'ms-kb-footnote' }, '从地图选主题，或按标题、关键词、正文找文档。'),
        h('div', { className: 'ms-kb-bar' },
          h('label', { className: 'ms-kb-search' },
            h('span', { className: 'ms-sr' }, '搜索知识全文'),
            h('input', {
              ref: inputRef, type: 'search', value: query, placeholder: '标题、关键词或正文里的一句话',
              onInput: function (event) { setQuery(event.target.value) },
              onKeyDown: function (event) { if (event.key === 'Enter') { event.preventDefault(); search(query) } },
            })),
          h('button', { type: 'button', className: 'ms-btn', onClick: function () { search(query) }, disabled: pending }, '搜索')),
        h('div', { className: 'ms-kb-sum' },
          h('button', {
            type: 'button', className: 'ms-kb-reset',
            onClick: function () { setQuery(''); setSubmitted(''); search('', 'all') },
          }, '全部岛屿'),
          h('span', null, topicName + ' · 显示 ' + list.length + ' 份')),
        canManage ? h('label', { className: 'ms-kb-sum' }, '可见范围', h('select', { value: filter, onChange: function (event) { closeDoc(); setFilter(event.target.value) } },
          h('option', { value: 'all' }, '全部'), h('option', { value: 'shared' }, '已共享'), h('option', { value: 'private' }, '仅桌面'))) : null,
        note ? h('p', { className: 'ms-kb-note', role: 'status' }, note, error ? button('重试', function () { search(submitted, topic) }) : null) : null,
        canManage ? h('p', { className: 'ms-kb-footnote' }, '共享只对你的私聊开放，群聊不可见。') : null,
        list.map(function (item) {
          var doc = item.doc
          return h('button', {
            key: doc.id + ':' + item.version, type: 'button', className: 'ms-kb-item',
            onClick: function (event) { returnFocus.current = event.currentTarget; setProblem(''); readDocPage(item, 0) },
          },
            h('strong', null, doc.title || doc.id),
            item.excerpt ? h('em', { className: 'ms-kb-excerpt' }, item.excerpt) : null,
            h('div', { className: 'ms-kb-meta' }, badge(doc.shared === true), h('span', null, '第 ' + item.version + ' 版' + (item.match ? ' · ' + item.match : ''))))
        }))

      return h('aside', { ref: cardRef, className: 'ms-card ms-kb-sheet' + (tracing ? ' is-window-tracing' : ''), 'aria-label': '知识群岛', onKeyDown: escape },
        h('header', { className: 'ms-event-head-bar', 'data-ink': 'head' },
        h('button', { type: 'button', className: 'ms-card-close', disabled: busy, 'aria-label': '关闭知识区', onClick: props.onClose }, '\u00d7'),
        h('div', { className: 'ms-kicker' }, 'K–01 / DOCUMENT INDEX'),
        h('h2', { className: 'ms-card-title' }, '知识群岛')),
        canViewHistory && !docOpen && !editor ? h('nav', { className: 'ms-kb-meta', 'data-ink': 'controls', 'aria-label': '知识群岛视图' },
          h('button', { type: 'button', className: 'ms-btn', 'aria-pressed': historyView === false, onClick: function () { setHistoryView(false) } }, '文档索引'),
          h('button', { type: 'button', className: 'ms-btn', 'aria-pressed': historyView === true, onClick: function () { setHistoryView(true) } }, '历史记忆'),
          h('button', { type: 'button', className: 'ms-btn', 'aria-pressed': showArchive, onClick: function () { setHistoryView('archive') } }, '归档对话'),
          h('button', { type: 'button', className: 'ms-btn', 'aria-pressed': showHeld, onClick: function () { setHistoryView('held') } }, '备份待恢复')) : null,
        showArchive ? h(ArchiveHistory, { key: 'archive:' + scope, source: 'desktop', cardRef: cardRef }) : null,
        showHistory ? h(HistoryArchive, { key: scope + ':' + (showHeld ? 'held' : 'history'), scope: scope, held: showHeld }) : null,
        !showHistory && !showArchive && notice ? h('p', { className: 'ms-kb-note', 'data-ink': 'body', role: 'status' }, notice) : null,
        !showHistory && !showArchive ? h('div', { className: 'ms-kb-layout', 'data-ink': 'body', hidden: !!(docOpen || editor) }, map, results) : null,
        problem ? h('p', { className: 'ms-kb-note', 'data-ink': 'body', role: 'alert' }, problem) : null,
        editor ? h('section', { className: 'ms-kb-doc', 'aria-label': editor.kind === 'share' ? '确认共享操作' : '编辑文档' },
          h('h3', { ref: panelFocus, tabIndex: -1 }, editor.kind === 'share' ? (editor.enabled ? '共享到你的私聊' : '撤回共享') : editor.doc ? '编辑文档' : '新建文档'),
          editor.kind === 'load' ? h('p', { role: 'status' }, '正在读取完整正文…') : h('form', { className: 'ms-kb-form', onSubmit: writeKnowledge },
            editor.kind === 'share' ? h('div', null,
              h('p', null, editor.doc.title + ' · 第 ' + editor.doc.version + ' 版 · 仅你的私聊，群聊不可见。'),
              h('p', null, '撤回只阻止未来取数，不能删除已经送入模型的上下文或发出的消息。')) : h('div', { className: 'ms-kb-form' },
              field('title', '标题', false, 120, true), field('text', '正文', true, 200000, true), field('topic', '主题（ops、index、ui、decisions 或 other）', false, 80), field('tags', '标签（每行一个）', true), field('aliases', '登记问法（每行一个）', true),
              h('p', { className: 'ms-kb-footnote' }, '保存的新版本仅桌面可见，不会自动共享。')),
            h('button', { type: 'submit', className: 'ms-btn', disabled: busy }, busy ? '正在提交…' : editor.kind === 'share' ? (editor.enabled ? '确认共享' : '确认撤回') : '保存文档')),
          button('取消', dismissEditor, busy)) : null,
        docOpen && !editor ? h('div', { className: 'ms-kb-doc', ref: docRef, role: 'region', 'aria-label': '文档全文' },
          h('div', { className: 'ms-kb-doc-head' },
            h('strong', { tabIndex: -1, ref: panelFocus }, doc.title || '文档'),
            button('收起', dismissDoc)),
          h('div', { className: 'ms-kb-meta' }, badge(!history && doc.shared === true), history ? h('span', null, '历史版本 · 只读') : null),
          !docOpen.loading ? h('div', { className: 'ms-kb-meta' },
            button('重读最新版', function () { setProblem(''); readDocPage({ doc: doc, version: null }, 0) }),
            editable ? button('编辑', function () { launch('edit') }) : null,
            editable ? button(doc.shared === true ? '撤回共享' : '共享到你的私聊', function () { launch('share') }, doc.shared !== true && !(shareStatus && shareStatus.available)) : null) : null,
          editable && doc.shared !== true && !(shareStatus && shareStatus.available) ? h('p', { className: 'ms-kb-note' }, '发布暂不可用：' + (shareStatus ? (shareStatus.reason || '未能确认私聊接收权限。') : '正在确认私聊接收权限…')) : null,
          latest > 1 ? h('form', { className: 'ms-kb-meta', onSubmit: pickVersion }, h('label', null, '历史版本（1–' + latest + '） ', h('input', { type: 'number', min: 1, max: latest, required: true, value: versionInput, onInput: function (event) { setVersionInput(event.target.value) } })), h('button', { type: 'submit', className: 'ms-btn', disabled: docOpen.loading }, '打开版本')) : null,
          h('p', { className: 'ms-kb-doc-meta' }, 'v' + docOpen.version + (docOpen.doc && docOpen.doc.source ? ' · 来源：' + docOpen.doc.source : '')
            + (docOpen.total ? ' · 第 ' + (docOpen.offset + 1) + '–' + (docOpen.offset + docOpen.text.length) + ' 字 / 共 ' + docOpen.total + ' 字' : '')),
          docError ? h('p', { className: 'ms-kb-note', role: 'status' }, docError) : null,
          docOpen.needsRestart ? h('p', { className: 'ms-kb-note', role: 'status' }, '当前服务还没加载新版分页，重启 DSH 后再打开可读余下正文。') : null,
          h('div', { className: 'ms-kb-doc-body', key: docOpen.doc.id + ':' + docOpen.version + ':' + docOpen.offset, 'aria-busy': docOpen.loading }, docOpen.text || (docOpen.loading ? '正在读全文…' : (docOpen.failed ? '' : '这一页没有文字。'))),
          docOpen.prevOffset != null || docOpen.nextOffset != null || docOpen.failed ? h('nav', { className: 'ms-kb-doc-head', 'aria-label': '文档分页' },
            h('button', { type: 'button', className: 'ms-btn', disabled: docOpen.loading || docOpen.prevOffset == null, onClick: function () { readDocPage(docOpen, docOpen.prevOffset) } }, '上一页'),
            docOpen.failed ? h('button', { type: 'button', className: 'ms-btn', onClick: function () { readDocPage(docOpen, docOpen.targetOffset) } }, '重试') : null,
            h('button', { type: 'button', className: 'ms-btn', disabled: docOpen.loading || docOpen.nextOffset == null, onClick: function () { readDocPage(docOpen, docOpen.nextOffset) } }, '下一页')) : null,
          !docOpen.loading && docOpen.total > DOC_PAGE_CHARS ? h(Pager, {
            total: docOpen.total, size: DOC_PAGE_CHARS, offset: docOpen.offset, busy: docOpen.loading, label: '文档分页',
            onGo: function (next) { readDocPage(docOpen, next) },
          }) : null) : null)
    }

    // ---------- 渲染循环 ----------
    // ---------- 记忆地形（照确认稿：灰白纸面 / 钴蓝刻线 / 手绘等高线） ----------
    var FIELD_W = 1000, FIELD_H = 638
    var FIELD_ORIGINS = [
      [136, 307, 107, 120], [355, 249, 134, 112], [586, 325, 126, 117],
      [775, 220, 112, 95], [751, 482, 118, 108], [901, 359, 88, 91],
      [361, 480, 127, 111],
    ]
    var FIELD_NAMES = ['近三天', '安全区', '消散区', '工作记忆', '熟悉的人', '旧日记忆', '随手笔记']
    var FIELD_TIME_ZONES = new Set([0, 1, 2, 5])
    var FIELD_LINKS = [[0,1],[0,6],[1,2],[1,6],[2,3],[2,4],[2,5],[2,6],[3,4],[3,5],[4,5],[4,6]]
    var FIELD_DAY = 86400000
    var FIELD_GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))
    function resetField(v) { v.fieldScale=1; v.fieldX=0; v.fieldY=0; v.fieldFocus=null; v.fieldMotion=null; fieldClearMagnet(v) }
    // 总览完整显示图幅；窗口变窄也不裁掉两侧的群标。
    function fieldFit(w, h) { return Math.min(w / FIELD_W, h / FIELD_H) }
    function fieldTransform(w,h,v) {
      var s = fieldFit(w, h) * (v.fieldScale || 1)
      return { x: w/2 - (FIELD_W/2)*s + (v.fieldX||0), y: h/2 - (FIELD_H/2)*s + (v.fieldY||0), s: s }
    }
    function fieldConstrain(v,w,h) {
      var s = fieldFit(w, h) * (v.fieldScale || 1)
      // 边界用「地图至少 65% 还在视野里」来算，并且跟着缩放一起放宽：
      // 老版本上界写死 w*0.60，缩到 2.7 倍以上时会把以鼠标为锚的位移夹回来，
      // 表现就是放大之后画面往回弹一下。这里放宽到「超出视口的那一半 + 35% 视口」，
      // 既夹得住拖拽，也不会跟锚点抢位置。
      var coverX = Math.max(0, (FIELD_W * s - w) * 0.5)
      var coverY = Math.max(0, (FIELD_H * s - h) * 0.5)
      var padX = coverX + w * 0.35, padY = coverY + h * 0.35
      v.fieldX = clamp(v.fieldX || 0, -padX, padX)
      v.fieldY = clamp(v.fieldY || 0, -padY, padY)
    }
    /** 以屏幕点 (px,py) 为锚缩放 */
    function fieldZoomAt(v,w,h,factor,px,py) {
      fieldClearMagnet(v)
      var t = fieldTransform(w,h,v), next = clamp((v.fieldScale||1)*factor, .72, 4.5)
      if (next === (v.fieldScale||1)) return false
      var wx = (px-t.x)/t.s, wy = (py-t.y)/t.s
      var s2 = fieldFit(w, h) * next
      v.fieldScale = next
      v.fieldX = px - (w/2 - (FIELD_W/2)*s2) - wx*s2
      v.fieldY = py - (h/2 - (FIELD_H/2)*s2) - wy*s2
      // 这里不再 fieldConstrain：锚点缩放本身就把鼠标那一点钉住了，
      // 再夹一次反而会把画面推开（放大后鼠标中心移位）。
      return true
    }
    function fieldHash(text, salt) {
      var v = 2166136261 ^ (salt || 0)
      var raw = String(text || '')
      for (var i = 0; i < raw.length; i += 1) { v ^= raw.charCodeAt(i); v = Math.imul(v, 16777619) >>> 0 }
      return (v >>> 0) / 4294967296
    }
    // 图谱分区只决定地图落点，不替换后端的保有等级、遗忘状态或读取规则。
    // 生命周期分区以后端为准；ageDays 是四舍五入的展示值，不能拿来卡 30/130 天。
    function fieldCluster(p, now) {
      if (!p) return -1
      if (p.kind === 'person') return 4
      if (p.kind === 'document' && (p.scope || 'self') === 'self') return 3
      if (p.kind === 'memory') return 6
      if (p.zone === 'dissipating') return 2
      if (p.zone === 'archive') return 5
      var clock = Number.isFinite(now) ? now : Date.now()
      var anchor = Number(p.anchorAt) || Number(p.lastEffectiveUseAt) || Number(p.createdAt)
      var age = anchor > 0 && Number.isFinite(anchor) ? Math.max(0, (clock - anchor) / FIELD_DAY) : Math.max(0, Number(p.ageDays) || 0)
      if (age <= 3) return 0
      return 1
    }
    function pendingPromises(scene) {
      return (scene.promises || []).filter(function (p) { return !p.status || p.status === 'pending' })
        .map(function (p) { return { id: p.id, kind: 'promise', scope: p.scope, title: p.what || p.title, createdAt: p.createdAt, zone: 'safe', retention: 1, promise: p } })
    }
    function archiveItems(scene, filter, readOnly) {
      var pool = (scene.planets || []).concat(scene.core || [], readOnly ? [] : pendingPromises(scene))
      return pool.filter(function (p) { return matchFilter(p, filter) })
        .sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0) })
    }
    function fieldRepresentatives(layout, filter, scale) {
      var limit = scale >= 3.15 ? Infinity : scale >= 2.7 ? 128 : scale >= 1.48 ? 36 : 9
      var key = (filter || 'all') + ':' + limit
      if (!layout.representatives.has(key)) {
        var ids = new Set()
        layout.islands.forEach(function (isl) {
          var matching = isl.dots.filter(function (n) { return matchFilter(n.p, filter) })
          if (scale >= 3.15) {
            matching.forEach(function (n) { ids.add(n.id) })
            return
          }
          // 用二次幂间隔做嵌套采样，放大只增加细节点，不会换掉已有代表点。
          var step = 1
          while (Math.ceil(matching.length / step) > limit) step *= 2
          matching.forEach(function (n, i) { if (i % step === 0) ids.add(n.id) })
        })
        layout.representatives.set(key, ids)
      }
      return layout.representatives.get(key)
    }
    // 「显示全部」：不过采样，把当前筛选下的每个记忆点都算进来（构造线开关用）
    function allFieldReps(layout, filter) {
      var ids = new Set()
      layout.dots.forEach(function (n) { if (matchFilter(n.p, filter)) ids.add(n.id) })
      return ids
    }
    function fieldLayout(scene, readOnly) {
      var cacheKey = readOnly ? 'fieldLayoutReadOnly' : 'fieldLayout'
      if (scene[cacheKey]) return scene[cacheKey]
      var groups = FIELD_ORIGINS.map(function () { return [] }), seen = new Set()
      function add(p) {
        var c = fieldCluster(p, scene.now)
        if (c < 0 || seen.has(p.id)) return
        seen.add(p.id)
        groups[c].push(p)
      }
      ;(scene.planets || []).forEach(add)
      ;(scene.core || []).forEach(add)
      if (!readOnly) pendingPromises(scene).forEach(add)
      var dots = [], byId = new Map(), islands = []
      groups.forEach(function (group, c) {
        var o = FIELD_ORIGINS[c]
        group.sort(function (a, b) { return String(a.id).localeCompare(String(b.id), 'en') })
        var members = []
        var phase = fieldHash('island', c + 11) * TAU
        group.forEach(function (p, i) {
          // 等面积螺旋：记录多时也能铺满整座岛，留出群标中心。
          var a = phase + i * FIELD_GOLDEN_ANGLE
          var r = Math.sqrt(.12 + .76 * (i + .5) / group.length)
          var dx = Math.cos(a) * r * o[2], dy = Math.sin(a) * r * o[3]
          var kind = p.kind === 'person' || p.kind === 'promise' ? 2 : p.kind === 'document' ? 1 : 0
          var n = {
            p: p, i: c, x: o[0] + dx + dy * .31, y: o[1] + dy - dx * .26,
            kind: kind, id: p.id,
          }
          members.push(n); dots.push(n); byId.set(p.id, n)
        })
        islands.push({ i: c, x: o[0], y: o[1], rx: o[2], ry: o[3], name: FIELD_NAMES[c], count: group.length, dots: members })
      })
      var personLinks = new Map()
      function connect(from, to) {
        if (!personLinks.has(from.id)) personLinks.set(from.id, new Set())
        personLinks.get(from.id).add(to)
      }
      ;(scene.relations || []).forEach(function (rel) {
        var from = rel && byId.get(rel.from), to = rel && byId.get(rel.to)
        if (!from || !to || from === to || (from.p.scope || 'self') !== (to.p.scope || 'self')) return
        if (from.p.kind !== 'person' && to.p.kind !== 'person') return
        connect(from, to); connect(to, from)
      })
      personLinks.forEach(function (neighbors, id) {
        personLinks.set(id, Array.from(neighbors).sort(function (a, b) {
          return (Number(b.p.createdAt) || 0) - (Number(a.p.createdAt) || 0) || String(a.id).localeCompare(String(b.id), 'en')
        }))
      })
      return (scene[cacheKey] = { islands: islands, dots: dots, byId: byId, personLinks: personLinks, representatives: new Map() })
    }
    function fieldLinkedNodes(layout, node, reps) {
      if (!node) return []
      var related = layout.personLinks.get(node.id)
      if (related || node.p.kind === 'person') return related ? related.slice(0, 6) : []
      return layout.islands[node.i].dots.filter(function (n) { return n !== node && reps.has(n.id) })
        .sort(function (a, b) { return Math.hypot(a.x-node.x,a.y-node.y)-Math.hypot(b.x-node.x,b.y-node.y) }).slice(0,3)
    }
    function fieldHubLinks(layout) {
      return FIELD_LINKS.map(function (link) { return [layout.islands[link[0]], layout.islands[link[1]]] })
        .filter(function (pair) { return pair[0].count > 0 && pair[1].count > 0 })
    }
    function fieldHubAvailable(hub, scope) {
      return !!hub && (hub.i !== 3 || scope !== 'her')
    }
    function fieldRegionItems(island) {
      return island ? island.dots.map(function (n) { return n.p }).sort(function (a, b) {
        return (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0) || String(a.id).localeCompare(String(b.id), 'en')
      }) : []
    }
    function fieldHubLabel(hub, sx, w) {
      var suffix = ' · ' + hub.count + ' 条'
      var text = '0' + (hub.i + 1) + ' / ' + hub.name + suffix
      var width = 40 + hub.name.length * 12 + suffix.length * 7
      var left = sx + 16 + width > w - 8
      var x = left ? sx - 16 : sx + 16
      if (!hub.count && w >= width + 16) x = left ? clamp(x, width + 8, w - 8) : clamp(x, 8, w - width - 8)
      return { x: x, left: left, width: width, text: text }
    }
    function fieldClearMagnet(v) { v.fieldMagnet=null; v.fieldTrail=null }
    function fieldMotionFor(v,layout,t,filter) {
      var m=v.fieldMotion
      return m&&m.layout===layout&&m.filter===filter&&m.x===t.x&&m.y===t.y&&m.s===t.s?m.offsets:null
    }
    function fieldUpdateMotion(v,layout,t,filter,nodes,pointer,active,hovered,linked) {
      var prior=fieldMotionFor(v,layout,t,filter), offsets=new Map(), settling=false
      var ease=1-Math.exp(-Math.max(1/240,Math.min(.08,v.fieldFrameDelta||.016))*23)
      var scan=!v.reduced&&!v.fieldDragging&&pointer&&pointer.inside&&pointer.pointerType!=='touch'?pointer:null
      if(!v.reduced&&!v.fieldDragging&&(scan||(prior&&prior.size)))nodes.forEach(function(n){
        var prev=prior&&prior.get(n.id)
        // 瞄准或固定时保住已经画出的位置，避免点和连线从鼠标底下跳走。
        if(n===active||n===hovered||linked.has(n)){if(prev)offsets.set(n.id,prev);return}
        var tx=0,ty=0
        if(scan){
          var dx=t.x+n.x*t.s-scan.x,dy=t.y+n.y*t.s-scan.y,d=Math.hypot(dx,dy)
          if(d>1&&d<73){var kick=Math.min((1-d/73)*25,d*.95);tx=dx/d*kick;ty=dy/d*kick}
        }
        var x=(prev?prev.x:0),y=(prev?prev.y:0)
        x+=(tx-x)*ease;y+=(ty-y)*ease
        if(Math.hypot(tx-x,ty-y)>.15)settling=true
        else{x=tx;y=ty}
        if(x||y)offsets.set(n.id,{x:x,y:y})
      })
      v.fieldSettle=settling
      v.fieldMotion={layout:layout,filter:filter,x:t.x,y:t.y,s:t.s,offsets:offsets}
      return offsets
    }
    function fieldApproaching(point, start, x, y) {
      if (!start) return false
      var dx=point.x-start.x, dy=point.y-start.y, length=Math.hypot(dx,dy)
      if (length<5) return false
      var tx=x-start.x, ty=y-start.y, d=Math.hypot(x-point.x,y-point.y)
      var ahead=(dx*tx+dy*ty)/length, miss=Math.abs(dx*ty-dy*tx)/length
      return Math.hypot(tx,ty)-d>=4 && ahead>=length-2 && miss<=5
    }
    function pickField(w,h,scene,v,x,y,filter,move) {
      var t = fieldTransform(w,h,v), layout = fieldLayout(scene), best = null
      var scale = v.fieldScale || 1, reps = fieldRepresentatives(layout, filter, scale)
      var offsets=fieldMotionFor(v,layout,t,filter)
      var last, start, trail
      if (move) {
        trail=v.fieldTrail
        if (!trail||trail.layout!==layout||trail.filter!==filter||trail.x!==t.x||trail.y!==t.y||trail.s!==t.s||trail.pointerId!==move.pointerId) {
          trail=v.fieldTrail={layout:layout,filter:filter,x:t.x,y:t.y,s:t.s,pointerId:move.pointerId,points:[]}
          v.fieldMagnet=null
        }
        trail.points=trail.points.filter(function(p){return move.at-p.at<=130})
        last=trail.points[trail.points.length-1]
        // 找最近一段足够长的轨迹；低速对准也能吸附，不把抖动当作移动方向。
        for(var i=trail.points.length-1;i>=0;i--){
          if(Math.hypot(x-trail.points[i].x,y-trail.points[i].y)>=5){start=trail.points[i];break}
        }
        trail.points.push({x:x,y:y,at:move.at})
        if(trail.points.length>32)trail.points.shift()
      }
      function hubHit(hit) { if(move){v.fieldMagnet=null;v.fieldTrail=null} return hit }
      // 轨迹上连着的每一条都必须点得开：这些点可能不在代表点里（采样会跳过它们），
      // 而且岛心那几颗常常正好压在群标/群名上——群标半径 8px、群名整条都是热区，
      // 会把它们抢走，于是「点开一条记忆」变成「打开整座岛」。所以先找轨迹命中，优先给它。
      var traceIds = new Set(traceView.hits || [])
      function traceNear(x, y, limit) {
        var found = null, least = limit
        if (!traceIds.size) return null
        layout.dots.forEach(function (n) {
          if (!traceIds.has(n.id)) return
          var nx = t.x + n.x*t.s, ny = t.y + n.y*t.s
          var off = offsets && offsets.get(n.id)
          if (off) { nx += off.x; ny += off.y }
          var d = Math.hypot(nx - x, ny - y)
          if (d < least) { least = d; found = n }
        })
        return found
      }
      // 群名文字本身就是点击目标：菱形右边那一条整块都算，不必精确点到菱形上。
      // 只认 17px 圆的话，用户按标签十次有九次落空，看起来就像「群名点不动」。
      var labelHit = null
      layout.islands.forEach(function (h) {
        if (!fieldHubAvailable(h, v.scope) || labelHit || scale >= 2.05) return
        var sx = t.x + h.x*t.s, sy = t.y + h.y*t.s
        var label = fieldHubLabel(h, sx, w)
        var left = label.left ? label.x - label.width : label.x
        if (x >= left - 5 && x <= left + label.width + 5 && y >= sy - 24 && y <= sy + 4) {
          labelHit = { id: '#hub:' + h.i, kind: 'hub', island: h }
        }
      })
      if (labelHit) {
        var traceOnLabel = traceNear(x, y, 14)
        return hubHit(traceOnLabel ? traceOnLabel.p : labelHit)
      }
      // 实心与空心群标都可点击，半径按屏幕算，不随缩放膨胀。
      var dist = 17
      layout.islands.forEach(function (h) {
        if (!fieldHubAvailable(h, v.scope)) return
        var sx = t.x + h.x*t.s, sy = t.y + h.y*t.s, d = Math.hypot(sx-x, sy-y)
        if (d < dist) { dist = d; best = { id: '#hub:' + h.i, kind: 'hub', island: h } }
      })
      if (best && dist <= 8) {
        var onTrace = traceNear(x, y, dist)
        return hubHit(onTrace ? onTrace.p : best)
      }
      var pin = v.fieldPin
      function eligible(n) {
        return reps.has(n.id) || traceIds.has(n.id) || (pin && pin.layout === layout && pin.filter === filter && (pin.id === n.id || pin.nodes.includes(n)))
      }
      var magnet = v.fieldMagnet
      var acquire = scale >= 1.48 ? 15 : 13
      var held = magnet && magnet.layout === layout && magnet.filter === filter && magnet.x===t.x && magnet.y===t.y && magnet.s===t.s && layout.byId.get(magnet.id)
      var heldOffset=held&&offsets&&offsets.get(held.id)
      var hx=held?t.x+held.x*t.s+(heldOffset?heldOffset.x:0):0
      var hy=held?t.y+held.y*t.s+(heldOffset?heldOffset.y:0):0
      var heldDistance=held?Math.hypot(hx-x,hy-y):Infinity
      var point={x:x,y:y}, candidate=null, nearest=Infinity, runnerUp=Infinity, direct=null
      layout.dots.forEach(function (n) {
        if (!eligible(n)) return
        var bx=t.x+n.x*t.s, by=t.y+n.y*t.s, offset=offsets&&offsets.get(n.id)
        var sx=bx+(offset?offset.x:0), sy=by+(offset?offset.y:0)
        var d=Math.hypot(sx-x,sy-y)
        // 轨迹命中点画的是 5–13px 的棱形，点击容差按它自己的大小给，别用普通点的 8px
        var reach = traceIds.has(n.id) ? (move ? 11 : 12) : (move ? 7 : 8)
        if(d<Math.min(dist,reach)){dist=d;best=n.p;direct=n}
        if(!move||!start) return
        // 轨迹瞄准上一帧真正看得到的位置，不以让位中的点本身的移动判定方向。
        if(d>acquire||!fieldApproaching(point,start,sx,sy))return
        if(d<nearest){runnerUp=nearest;nearest=d;candidate=n}
        else if(d<runnerUp)runnerUp=d
      })
      // 点击只认当前画出的点；磁吸只影响悬停视场，不接管点击。
      if(!move)return best
      if(best&&best.kind==='hub')return hubHit(best)
      if(direct&&held&&direct!==held){v.fieldMagnet=null;v.fieldTrail=null;return best}
      var release=held&&last&&heldDistance-Math.hypot(hx-last.x,hy-last.y)>2
      if(held&&eligible(held)&&heldDistance<=acquire+6&&!release)return held.p
      v.fieldMagnet=null
      if(held){v.fieldTrail=null;return best}
      if(candidate&&runnerUp-nearest>=3&&(!direct||direct===candidate)){
        v.fieldMagnet={layout:layout,filter:filter,id:candidate.id,x:t.x,y:t.y,s:t.s}
        return candidate.p
      }
      return best
    }
    // ─── 检索轨迹 ───────────────────────────────────────────────────────────
    // 只叠一层，不动星图：线路编排、配色、节奏全部沿用离线原稿
    // （design/memory-recall-relay/recall.js）。真实命中来自 /api/orbit/trace，
    // 这里只画「已经过滤、裁剪、排序后的最终结果」，不参与检索、不拦结果。
    // 正文、查询词、提示词、QQ 号一律不画也不显示。
    var TRACE_RGB = '122,162,215'
    var TRACE_ICE = '#f6fbff'
    var TRACE_BLUE = '#668fc6'
    var TRACE_DEEP = '#254475'
    var TRACE_TINT = '#d7e9fc'
    // 与 relay 原稿相同的区域推进顺序：近三天 → 随手笔记 → 安全区 → 消散区 → 工作记忆 → 旧日记忆
    var TRACE_ORDER = [0, 6, 1, 2, 3, 5]
    var TRACE_PERIOD = 2700
    var TRACE_PREF = 'memory-brain:recall-trace'
    var MB_SKIN_PREF = 'memory-brain:atlas-skin'
    // v2 的 key 是服务端生成的不透明值；永远不复用旧 key，更不推导正文或身份。
    var CLASSIC_TONES = {
      light: { paper: '#f3f7fd', plate: '#ffffff', ink: '#122d55', quiet: '#405b80', rim: '#a9c4e9', grid: 'rgba(36,83,151,.12)', sea: 'rgba(36,83,151,.07)' },
      dark: { paper: '#0d1b2d', plate: '#132840', ink: '#e9f3ff', quiet: '#afc8e6', rim: '#385b85', grid: 'rgba(136,184,244,.12)', sea: 'rgba(61,139,228,.12)' },
    }
    function classicReader(root) {
      var body = document.body
      var probe = ''
      try { probe = getComputedStyle(body).getPropertyValue('--dsh-boot-bg') || getComputedStyle(root || body).backgroundColor } catch (_) {}
      var raw = String(probe || '').trim().toLowerCase()
      var match = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(raw) || /^#([0-9a-f]{6})/.exec(raw)
      var darkness = match ? (match.length === 4 ? (+match[1] * .2126 + +match[2] * .7152 + +match[3] * .0722) : (parseInt(match[1], 16) >> 16) * .2126 + ((parseInt(match[1], 16) >> 8) & 255) * .7152 + (parseInt(match[1], 16) & 255) * .0722) / 255 : null
      var hostDark = !!(body && body.hasAttribute('data-ds-dark-theme'))
      if (hostDark) return 'dark'
      if (darkness !== null) return darkness < .42 ? 'dark' : 'light'
      try { if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark' } catch (_) {}
      return 'light'
    }
    // 只用一份绘图层与同一份布局。旧主题函数原样保留，切换只改本次绘制的色板与走线。
    function classicInk(g, width, height, dpr, scene, view, hoverId, selectedId, pointer, filter, dark) {
      view.hoverPoint = null
      var c = CLASSIC_TONES[dark ? 'dark' : 'light']
      var surface = !!(view && view.field)
      g.save()
      g.globalAlpha = 1
      g.setTransform(dpr, 0, 0, dpr, 0, 0)
      g.clearRect(0, 0, width, height)
      g.fillStyle = c.paper
      g.fillRect(0, 0, width, height)
      g.lineCap = 'round'; g.lineJoin = 'round'; g.setLineDash([])
      function line(x, y, xx, yy, alpha, weight, dash) {
        g.beginPath(); g.moveTo(x, y); g.lineTo(xx, yy)
        g.globalAlpha = alpha; g.strokeStyle = c.rim; g.lineWidth = weight || 1
        if (dash) g.setLineDash(dash)
        g.stroke(); g.setLineDash([]); g.globalAlpha = 1
      }
      function circle(x, y, r, stroke, fill, alpha, weight) {
        g.beginPath(); g.arc(x, y, Math.max(.35, r), 0, TAU)
        if (fill) { g.fillStyle = fill; g.fill() }
        if (stroke) { g.globalAlpha = alpha == null ? 1 : alpha; g.strokeStyle = stroke; g.lineWidth = weight || 1; g.stroke(); g.globalAlpha = 1 }
      }
      function caption(text, x, y, alpha, align, size) {
        g.font = (size || 11) + 'px "Cascadia Mono",Consolas,"Microsoft YaHei",monospace'
        g.textAlign = align || 'left'; g.textBaseline = 'middle'
        g.globalAlpha = alpha == null ? 1 : alpha; g.fillStyle = c.quiet; g.fillText(text, x, y); g.globalAlpha = 1
      }
      if (!scene) { g.restore(); return }
      if (surface) {
        var tr = fieldTransform(width, height, view)
        g.save()
        g.translate(tr.x, tr.y); g.scale(tr.s, tr.s)
        var ink = c.ink, hair = c.rim
        g.beginPath()
        for (var gx = 0; gx <= FIELD_W; gx += 40) { g.moveTo(gx, 0); g.lineTo(gx, FIELD_H) }
        for (var gy = 0; gy <= FIELD_H; gy += 40) { g.moveTo(0, gy); g.lineTo(FIELD_W, gy) }
        g.strokeStyle = c.grid; g.lineWidth = .85; g.stroke()
        g.strokeStyle = hair; g.lineWidth = 1; g.globalAlpha = .72; g.strokeRect(18, 19, 964, 600); g.globalAlpha = 1
        // 图纸坐标、标尺均为底图标注；不冒充数据标签。
        for (var mark = 0; mark <= 960; mark += 80) {
          g.beginPath(); g.moveTo(20 + mark, 19); g.lineTo(20 + mark, 25)
          g.moveTo(20 + mark, 613); g.lineTo(20 + mark, 619); g.strokeStyle = hair; g.stroke()
        }
        for (var markY = 0; markY <= 560; markY += 80) {
          g.beginPath(); g.moveTo(18, 35 + markY); g.lineTo(24, 35 + markY)
          g.moveTo(976, 35 + markY); g.lineTo(982, 35 + markY); g.strokeStyle = hair; g.stroke()
        }
        g.font = '600 11px "Cascadia Mono",Consolas,monospace'; g.fillStyle = c.quiet; g.textBaseline = 'middle'
        g.fillText('MB / FIELD SURVEY', 42, 43)
        g.textAlign = 'right'; g.fillText('1000 × 638  /  LOCAL MAP', 955, 43)
        g.textAlign = 'left'; g.fillText('INDEX / 07', 40, 592)
        g.fillStyle = dark ? 'rgba(25,68,123,.48)' : 'rgba(43,104,184,.11)'
        g.beginPath(); g.moveTo(34, 576); g.lineTo(118, 576); g.lineTo(34, 608); g.closePath(); g.fill()
        g.globalAlpha = .60; g.strokeStyle = hair; g.lineWidth = .8
        g.beginPath(); g.moveTo(34, 608); g.lineTo(118, 576); g.stroke()
        g.beginPath(); g.moveTo(86, 560); g.lineTo(130, 560); g.moveTo(95, 554); g.lineTo(95, 566); g.stroke()
        g.globalAlpha = 1
        g.restore()
        var layout = fieldLayout(scene)
        var scale = view.fieldScale || 1
        var reduced = !!view.reduced
        var active = pointer && pointer.inside && pointer.pointerType !== 'touch' ? pointer : null
        // 区域边界是可互动底图；周围刻度随画布坐标移动，不是额外的记忆。
        layout.islands.forEach(function (isl) {
          var sx = tr.x + isl.x * tr.s, sy = tr.y + isl.y * tr.s
          if (!isl.count) return
          var rx = isl.rx * tr.s, ry = isl.ry * tr.s
          g.save(); g.beginPath(); g.ellipse(sx, sy, rx, ry, -.31, 0, TAU)
          g.fillStyle = dark ? (isl.i === 3 ? 'rgba(54,127,221,.12)' : 'rgba(32,91,170,.09)') : (isl.i === 3 ? 'rgba(61,132,220,.105)' : 'rgba(111,157,222,.075)')
          g.fill(); g.strokeStyle = c.rim; g.globalAlpha = .56; g.lineWidth = 1; g.stroke()
          g.setLineDash([3, 5]); g.beginPath(); g.ellipse(sx, sy, Math.max(2, rx - 6), Math.max(2, ry - 6), -.31, 0, TAU); g.globalAlpha = .34; g.stroke(); g.restore()
          // 刻度沿区间短轴排在点群外，不随定位吸引跳动。
          var ang = -1.9; var tick = 5.5
          for (var j = 0; j < 4; j += 1) {
            var ax = sx + rx * Math.cos(ang), ay = sy + ry * Math.sin(ang)
            line(ax, ay, ax + Math.cos(ang) * tick, ay + Math.sin(ang) * tick, .33, .8)
            ang += .26
          }
        })
        var links = fieldHubLinks(layout)
        links.forEach(function (pair) {
          var a = pair[0], b = pair[1]
          var ax = tr.x + a.x * tr.s, ay = tr.y + a.y * tr.s, bx = tr.x + b.x * tr.s, by = tr.y + b.y * tr.s
          g.save(); g.beginPath(); g.moveTo(ax, ay); g.bezierCurveTo(ax + (bx - ax) * .38, ay + (by - ay) * .38 - 16, bx - (bx - ax) * .32, by - (by - ay) * .32 - 12, bx, by)
          g.setLineDash([3, 5]); g.strokeStyle = dark ? '#609ee8' : '#6c9dd8'; g.lineWidth = 1; g.globalAlpha = .36; g.stroke(); g.restore()
          // 两端只用真实存在的区域。
          if (scale > .82) {
            var tx = ax + (bx - ax) * .51, ty = ay + (by - ay) * .51 - 11
            line(tx - 3, ty - 2, tx + 1, ty + 2, .62, .9); line(tx + 1, ty + 2, tx + 4, ty - 2, .62, .9)
          }
        })
        var reps = new Set(fieldRepresentatives(layout, filter, scale))
        if (view.fieldLines) reps = new Set(allFieldReps(layout, filter))
        var offsets = fieldMotionFor(view, layout, tr, filter)
        function spot(n) {
          var offset = offsets && offsets.get(n.id)
          return { x: tr.x + n.x * tr.s + (offset ? offset.x : 0), y: tr.y + n.y * tr.s + (offset ? offset.y : 0) }
        }
        var activeNode = (hoverId || selectedId) && layout.byId.get(hoverId || selectedId)
        var realHit = view.recallTrace && traceView.hits && traceView.hits.length ? new Set(traceView.hits) : null
        if (realHit) realHit.forEach(function (id) { var n = layout.byId.get(id); if (!n) return; reps.add(id) })
        activeNode = activeNode && (reps.has(activeNode.id) || (realHit && realHit.has(activeNode.id))) ? activeNode : null
        var linked = new Set(); var related = activeNode && layout.personLinks.get(activeNode.id)
        if (activeNode && related) related.slice(0, 8).forEach(function (id) { linked.add(id) })
        if (activeNode && !related) {
          layout.islands[activeNode.i].dots.filter(function (n) { return n !== activeNode && reps.has(n.id) })
            .sort(function (a, b) { return Math.hypot(a.x - activeNode.x, a.y - activeNode.y) - Math.hypot(b.x - activeNode.x, b.y - activeNode.y) }).slice(0, 3)
            .forEach(function (n) { linked.add(n.id) })
        }
        if (activeNode || view.fieldLines) (scene.relations || []).forEach(function (rel) {
          var a = layout.byId.get(rel.from), b = layout.byId.get(rel.to)
          if (!a || !b || !matchFilter(a.p, filter) || !matchFilter(b.p, filter)) return
          if (!view.fieldLines && a !== activeNode && b !== activeNode && !linked.has(a.id) && !linked.has(b.id)) return
          if (!reps.has(a.id) && !(realHit && realHit.has(a.id)) || !reps.has(b.id) && !(realHit && realHit.has(b.id))) return
          var pa = spot(a), pb = spot(b)
          line(pa.x, pa.y, pb.x, pb.y, activeNode && (a === activeNode || b === activeNode) ? .76 : .24, activeNode ? 1.15 : .72, [3, 4])
        })
        layout.dots.forEach(function (n) {
          if (!reps.has(n.id) && n !== activeNode && !linked.has(n.id)) return
          if (!matchFilter(n.p, filter)) return
          var pt = spot(n); if (pt.x < -14 || pt.x > width + 14 || pt.y < -14 || pt.y > height + 14) return
          var rank = n === activeNode || linked.has(n.id) || (realHit && realHit.has(n.id))
          if (n.kind === 2) {
            g.save(); g.translate(pt.x, pt.y); g.rotate(Math.PI / 4)
            g.fillStyle = rank ? (dark ? '#9ccaff' : '#356cba') : c.plate; g.strokeStyle = dark ? '#a8d8ff' : '#2c67ad'; g.globalAlpha = rank ? 1 : .86
            g.fillRect(-3.7, -3.7, 7.4, 7.4); g.lineWidth = 1.15; g.strokeRect(-3.7, -3.7, 7.4, 7.4); g.restore()
          } else if (n.kind === 1) {
            circle(pt.x, pt.y, 4, dark ? '#89c6ff' : '#3169b5', rank ? dark ? '#3a85d6' : '#e0edff' : c.plate, .96, 1.15)
            circle(pt.x, pt.y, .85, null, dark ? '#b2deff' : '#2e65af', 1)
          } else {
            var color = n.p && n.p.zone === 'dust' ? (dark ? '#8daecd' : '#7b8ca0') : n.p && n.p.zone === 'dissipating' ? (dark ? '#b7cbe9' : '#799abf') : (dark ? '#a9d6ff' : '#3e75b5')
            circle(pt.x, pt.y, 2.6, null, color, .9)
            if (n === activeNode) circle(pt.x, pt.y, 10, dark ? '#c0e2ff' : '#255b9f', null, .95, 1.35)
          }
        })
        // 群标只标真实区域，空入口不伪造点数。
        layout.islands.forEach(function (isl) {
          if (!fieldHubAvailable(isl, view.scope) || !isl.count) return
          var sx = tr.x + isl.x * tr.s, sy = tr.y + isl.y * tr.s
          var pos = fieldHubLabel(isl, sx, width)
          g.fillStyle = dark ? 'rgba(17,37,62,.91)' : 'rgba(246,250,255,.90)'
          g.fillRect(pos.left ? pos.x - pos.width + 4 : pos.x - 4, sy - 20, pos.width - 4, 20)
          g.fillStyle = c.ink; g.textAlign = pos.left ? 'right' : 'left'; g.textBaseline = 'middle'
          g.font = '600 12px "Cascadia Mono",Consolas,"Microsoft YaHei",monospace'
          g.fillText(pos.text, pos.x, sy - 10)
          // 区域名不遮住图幅中心；圆角符号的数值来自真实 isl.count。
          g.save(); g.translate(sx, sy); g.rotate(Math.PI / 4); g.strokeStyle = dark ? '#89c7ff' : '#326db6'; g.lineWidth = 1
          g.globalAlpha = .84; g.strokeRect(-4, -4, 8, 8); g.restore()
        })
        if (activeNode) {
          var focus = spot(activeNode)
          circle(focus.x, focus.y, 14, dark ? '#cee5ff' : '#1e529d', null, .84, 1.05)
          var label = (KIND_LABEL[activeNode.p.kind] || '记忆') + ' / ' + (activeNode.p.title || '（无题）')
          g.font = '600 13px "Microsoft YaHei","PingFang SC",sans-serif'; g.textAlign = focus.x > width - 180 ? 'right' : 'left'; g.textBaseline = 'middle'
          var lx = clamp(focus.x + (g.textAlign === 'right' ? -23 : 23), 18, width - 18), ly = clamp(focus.y + 25, 24, height - 22)
          g.lineWidth = 4; g.strokeStyle = c.paper; g.strokeText(label, lx, ly); g.fillStyle = c.ink; g.fillText(label, lx, ly)
          view.hoverPoint = focus
        } else view.hoverPoint = null
        if (view.recallTrace) {
          // 只有真实命中才落点、连线和标计数。按实际布局/相机投影绘制，不用示意数据。
          var counts = traceView.counts || {}
          var routes = traceRoute(layout, traceView.hits, function (n) { var p = spot(n); return [p.x, p.y] })
          var live = routes.list
          if (live.length) {
            g.save(); g.lineWidth = 1.55; g.strokeStyle = dark ? '#8ed2ff' : '#2870ba'; g.globalAlpha = .8
            g.setLineDash(live.length > 1 ? [] : [5, 7])
            g.beginPath(); live.forEach(function (item, i) {
              var p = item.p
              if (!i) g.moveTo(p[0], p[1])
              else { var prev = live[i - 1].p; g.bezierCurveTo(prev[0] + (p[0] - prev[0]) * .43, prev[1] - 9, p[0] - (p[0] - prev[0]) * .43, p[1] - 9, p[0], p[1]) }
            }); g.stroke(); g.setLineDash([])
            live.forEach(function (item, i) {
              var x = item.p[0], y = item.p[1], r = Math.max(4.5, 6.6 - i * .23)
              g.globalAlpha = dark ? .18 : .14; g.fillStyle = dark ? '#80c6ff' : '#2a79cd'; circle(x, y, r * 3.8, null, g.fillStyle, 1)
              g.globalAlpha = .42 + .09 * (i % 3); g.strokeStyle = dark ? '#b9e5ff' : '#1556a2'; g.lineWidth = 1.05
              g.beginPath(); g.arc(x, y, r + 4 + i % 3, 0, TAU); g.stroke(); g.globalAlpha = 1
              g.save(); g.translate(x, y); g.rotate(Math.PI / 4); g.fillStyle = dark ? '#f0faff' : '#1556a2'; g.fillRect(-3, -3, 6, 6); g.strokeStyle = dark ? '#2166af' : '#f0f8ff'; g.lineWidth = 1; g.strokeRect(-3, -3, 6, 6); g.restore()
              var count = counts[item.node.id]
              if (count) {
                var badge = '×' + count
                g.font = '600 11px "Cascadia Mono",Consolas,monospace'; g.textAlign = 'center'; g.textBaseline = 'middle'
                var bw = g.measureText(badge).width + 10
                g.fillStyle = dark ? '#162f4b' : '#ffffff'; g.fillRect(x - bw / 2, y - 28, bw, 15)
                g.strokeStyle = dark ? '#598bb8' : '#7ea6d5'; g.lineWidth = .8; g.strokeRect(x - bw / 2, y - 28, bw, 15)
                g.fillStyle = dark ? '#d3eeff' : '#123d75'; g.fillText(badge, x, y - 20)
              }
            })
            g.restore()
          }
        }
        if (!view.preview && view.peekDays !== null && view.peekDays !== undefined) {
          caption(view.peekDays === 0 ? '对照 / 现在' : '预演 +' + view.peekDays + ' 天', 16, height - 16, .9)
        }
      } else {
        syncView(view, width, height)
        view.hoverPoint = null
        var cx = view.cx, cy = view.cy
        var p = (scene && scene.params) || {}
        var rOut = p.rOut || 4.2, rSafe = p.rSafe || 1.55, rCore = p.rCore || .4
        var radius = mapRadius(rOut, rOut) * view.zoom, lake = lakeRadius(rCore, rOut, view.zoom), safe = mapRadius(rSafe, rOut) * view.zoom
        var bright = dark ? '#b7dbff' : '#225496'
        var rim = dark ? '#4a79ac' : '#87afd9'
        circle(cx, cy, radius, rim, dark ? 'rgba(13,31,53,.19)' : 'rgba(233,242,254,.27)', .85, 1.2)
        circle(cx, cy, Math.max(2, radius - 8), rim, null, .42, 1)
        line(cx - radius - 14, cy, cx + radius + 14, cy, .55, 1)
        line(cx, cy - radius - 14, cx, cy + radius + 14, .55, 1)
        ;[.34, .64, .83].forEach(function (part) { circle(cx, cy, radius * part, rim, null, .36, .85) })
        // 半径刻度在 x 轴左半和右侧，加四个基准十字。
        for (var i = 0; i <= 20; i += 1) {
          var angle = (i / 20) * TAU, a = Math.cos(angle), b = Math.sin(angle), m = radius + 5, n = radius + (i % 5 === 0 ? 11 : 8)
          line(cx + a * m, cy + b * m, cx + a * n, cy + b * n, i % 5 === 0 ? .84 : .46, .85)
        }
        circle(cx, cy, safe, rim, null, .56, 1)
        safe && g.setLineDash([2, 4])
        circle(cx, cy, Math.max(1, safe - 4), rim, null, .35, .8)
        g.setLineDash([])
        var ringColor = dark ? '#234a75' : '#dae8f9'
        circle(cx, cy, lake, dark ? '#83b6e5' : '#2d67a9', ringColor, .9, 1.2)
        circle(cx, cy + 1, Math.max(2, lake - 3), null, dark ? '#153a62' : '#d9e9fb', .95)
        caption('CORE / 01', cx, cy - 8, .86, 'center', width < 380 ? 9 : 10)
        caption(rCore + ' · ' + rSafe + ' · ' + rOut + ' R', cx, cy + 9, .85, 'center', width < 380 ? 8 : 10)
        var points = new Map()
        var focusId = hoverId || selectedId
        var focal = null
        function dot(p, position, size, isDiamond) {
          var active = p.id === focusId
          var allowed = matchFilter(p, filter) && (!view.guide || matchFilter(p, view.guide))
          g.save(); g.globalAlpha = active || allowed ? .94 : .14
          if (isDiamond) {
            g.translate(position.x, position.y); g.rotate(Math.PI / 4)
            g.fillStyle = dark ? (active ? '#edf8ff' : '#77bceb') : (active ? '#1c5995' : '#528bc2')
            g.fillRect(-size, -size, size * 2, size * 2); g.strokeStyle = dark ? '#b8e2ff' : '#17477a'; g.lineWidth = .85; g.strokeRect(-size, -size, size * 2, size * 2)
          } else circle(position.x, position.y, size, null, active ? bright : (dark ? '#a5d5fb' : '#4e86bd'), null)
          g.restore()
        }
        function mark(p, point, size, isDiamond) {
          points.set(p.id, point)
          if (p.id === focusId) focal = { p: p, at: point }
          dot(p, point, size, isDiamond)
        }
        for (var planet of scene.planets) {
          var pos = orbitOf(planet, timeOf(view), rSafe, rOut)
          var point = project(view, pos.x, pos.y, pos.z)
          var ghost = view.preview && view.preview.get(planet.id)
          if (ghost && Math.abs(ghost.radius - planet.radius) > .05) {
            var future = orbitOf(ghost, timeOf(view), rSafe, rOut), fp = project(view, future.x, future.y, future.z)
            line(point.x, point.y, fp.x, fp.y, planet.id === focusId ? .9 : .34, 1, [2, 4])
            circle(fp.x, fp.y, 2, null, bright, planet.id === focusId ? .95 : .42)
          }
          mark(planet, point, clamp(planet.size * .65, 1.4, 4), planet.kind === 'document')
        }
        for (var item of scene.core) {
          var corePos = item.kind === 'person' ? personOrbit(item, timeOf(view), rSafe, rOut) : orbitOf(coreDot(item), timeOf(view), .4, rOut)
          mark(item, project(view, corePos.x, corePos.y, corePos.z), item.kind === 'person' ? 3.4 : 1.7, item.kind === 'person')
        }
        for (var pr of scene.promises) {
          if (pr.status && pr.status !== 'pending') continue
          mark({ id: pr.id, kind: 'promise', title: pr.what || '约定' }, promisePoint(view, pr, scene.now, .4, rOut).p, 3.4, true)
        }
        if (focal) {
          for (var rel of scene.relations) {
            var other = rel.from === focusId ? points.get(rel.to) : rel.to === focusId ? points.get(rel.from) : null
            if (other) line(focal.at.x, focal.at.y, other.x, other.y, .78, 1.1)
          }
          view.hoverPoint = focal.at
          circle(focal.at.x, focal.at.y, 8.2, dark ? '#d6ecff' : '#1c579d', null, .97, 1.1)
          if (selectedId === focusId || !pointer.inside || view.classicSkin) {
            var shortLabel = String(focal.p.title || '档案').slice(0, width < 560 ? 8 : 14)
            var labelWidth = shortLabel.length * (width < 560 ? 10.5 : 11.5) + 16
            var toward = focal.at.x < width - labelWidth - 12
            var tx = clamp(focal.at.x + (toward ? 20 : -20), 10, width - 10), ty = focal.at.y < 58 ? focal.at.y + 24 : focal.at.y - 24
            if (view.classicSkin) {
              g.save(); g.fillStyle = dark ? 'rgba(19,40,64,.94)' : 'rgba(255,255,255,.96)'
              g.fillRect(toward ? tx - 5 : tx - labelWidth + 5, ty - 11, labelWidth, 22)
              g.strokeStyle = c.rim; g.lineWidth = .8
              g.strokeRect(toward ? tx - 5 : tx - labelWidth + 5, ty - 11, labelWidth, 22)
              g.fillStyle = c.ink; g.font = '600 ' + (width < 560 ? 11 : 11.5) + 'px "Microsoft YaHei","PingFang SC",sans-serif'
              g.textBaseline = 'middle'; g.textAlign = toward ? 'left' : 'right'; g.fillText(shortLabel, tx, ty); g.restore()
            } else caption(shortLabel, tx, ty, .96, toward ? 'left' : 'right', 11.5)
          }
        }
        caption('ORBIT / ' + rOut.toFixed(1) + ' R', cx, cy + radius - 11, .88, 'center')
        if (view.recallTrace) {
          var hitCounts = traceView.counts || {}
          var hitIds = new Set(traceView.hits || [])
          var hitsAt = []
          for (var n of scene.planets.concat(scene.core || [])) {
            if (hitIds.has(n.id) && points.has(n.id)) hitsAt.push({ id: n.id, at: points.get(n.id) })
          }
          scene.promises.forEach(function (item) { if (item.id && hitIds.has(item.id) && points.has(item.id)) hitsAt.push({ id: item.id, at: points.get(item.id) }) })
          if (hitsAt.length) {
            g.save(); g.strokeStyle = dark ? '#8dd2ff' : '#2367ad'; g.lineWidth = 1.45; g.setLineDash(hitsAt.length > 1 ? [] : [5, 6])
            g.beginPath(); hitsAt.forEach(function (hit, i) {
              var x = hit.at.x, y = hit.at.y
              if (!i) g.moveTo(x, y)
              else { var prev = hitsAt[i - 1].at; g.bezierCurveTo(prev.x + (x - prev.x) * .42, prev.y - 9, x - (x - prev.x) * .42, y - 9, x, y) }
            }); g.globalAlpha = .78; g.stroke(); g.setLineDash([])
            hitsAt.forEach(function (hit, i) {
              var x = hit.at.x, y = hit.at.y
              circle(x, y, 9.5 + i % 3, dark ? '#bce8ff' : '#195da8', null, .92, 1.15)
              circle(x, y, 3.8, null, dark ? '#f0faff' : '#145a9f', 1)
              var count = hitCounts[hit.id]
              if (count) {
                var label = '×' + count
                g.font = '600 11px "Cascadia Mono",Consolas,monospace'; g.textAlign = 'center'; g.textBaseline = 'middle'
                var lw = g.measureText(label).width + 10
                g.fillStyle = dark ? '#152f4d' : '#ffffff'; g.fillRect(x - lw / 2, y - 28, lw, 15)
                g.strokeStyle = dark ? '#5e91bf' : '#7fa8d4'; g.lineWidth = .8; g.strokeRect(x - lw / 2, y - 28, lw, 15)
                g.fillStyle = dark ? '#d9efff' : '#16457f'; g.fillText(label, x, y - 20)
              }
            }); g.restore()
          }
        }
      }
      g.restore()
    }
    function timeOf(view) { return view.time || 0 }

    // 轨迹只活在内存里（重启即清），也不落盘任何正文。
    var traceView = {
      started: 0, key: '', pausedAt: null, hits: [], counts: {},
      origin: 'desktop', replied: false, ready: false,
    }

    function traceRgba(alpha) { return 'rgba(' + TRACE_RGB + ',' + alpha + ')' }
    function traceClamp(x) { return x < 0 ? 0 : x > 1 ? 1 : x }
    function traceEase(x) { return x * x * (3 - 2 * x) }
    function traceMix(a, b, f) { return a + (b - a) * f }

    /** 三次贝塞尔 + 弧长采样：原稿的线条手感就来自这里，别换成二次曲线。 */
    function traceEdge(a, b, head, tail) {
      var dx = (b[0] - a[0]) * .43
      var c = [a[0] + dx, a[1] + head], d = [b[0] - dx, b[1] + tail]
      var path = [[a[0], a[1], 0]]
      var length = 0
      for (var i = 1; i <= 32; i += 1) {
        var t = i / 32, u = 1 - t
        var x = u * u * u * a[0] + 3 * u * u * t * c[0] + 3 * u * t * t * d[0] + t * t * t * b[0]
        var y = u * u * u * a[1] + 3 * u * u * t * c[1] + 3 * u * t * t * d[1] + t * t * t * b[1]
        length += Math.sqrt((x - path[i - 1][0]) * (x - path[i - 1][0]) + (y - path[i - 1][1]) * (y - path[i - 1][1]))
        path.push([x, y, length])
      }
      return { path: path, length: length }
    }

    /**
     * 把真实命中排成一条路线：按屏幕横坐标从左到右，一笔走过去。
     * 不按「哪个区先哪个区后」——区域在图上的位置本来就不按横坐标排，
     * 按区走会在两边之间折返，看着就是光流到处乱窜。
     * 「熟悉的人」里的那个命中照常参与排序（它本来就是这条线里最靠右的一段），
     * 只是额外记下来：线要经过的那个人就是它，不是区域中心。
     */
    function traceRoute(layout, hits, point) {
      var seen = new Set()
      var list = []
      var familiar = null
      ;(hits || []).forEach(function (id) {
        if (seen.has(id)) return
        var node = layout.byId.get(id)
        if (!node) return
        seen.add(id)
        var p = point(node)
        var item = { node: node, p: p, x: p[0], y: p[1] }
        if (node.i === 4 && (!familiar || item.x > familiar.x)) familiar = item
        list.push(item)
      })
      list.sort(function (a, b) { return a.x - b.x || a.y - b.y })
      return { list: list, familiar: familiar }
    }

    function traceNetwork(left, entry, route, right, s) {
      var edges = [], hits = [], junctions = []
      function dist(a, b) { return Math.sqrt((a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1])) }
      function wire(a, b, from, to, head, tail) {
        if (dist(a, b) < .5) return false
        var curve = traceEdge(a, b, (head || 0) * s, (tail || 0) * s)
        edges.push({ path: curve.path, length: curve.length, from: from, to: to })
        return true
      }
      var initial = 650
      var time = 0
      var cursor = left
      if (route.length) { wire(left, entry, 0, initial, 12, 0); time = initial; cursor = entry }
      // 每段按实际屏幕距离给时间：远的多走一会儿，近的别拖。
      route.forEach(function (item) {
        var span = Math.max(170, Math.min(620, dist(cursor, item.p) * 1.6))
        var bow = Math.max(-18, Math.min(18, (cursor[1] - item.p[1]) * .22 / s))
        if (wire(cursor, item.p, time, time + span, bow, 0)) time += span
        hits.push({ p: item.p, at: time, id: item.node ? item.node.id : '', last: item === route[route.length - 1] })
        cursor = item.p
      })
      if (route.length) junctions.push({ p: entry, at: initial })
      var mergeAt = time
      var finish = time + 1220
      wire(cursor, right, time + 130, finish, 104, 86)
      return { edges: edges, hits: hits, junctions: junctions, mergeAt: mergeAt, finish: finish }
    }

    function traceAt(route, distance) {
      var path = route.path, length = route.length
      var d = Math.max(0, Math.min(length, distance))
      var lo = 0, hi = path.length - 1
      while (hi - lo > 1) { var mid = (hi + lo) >> 1; if (path[mid][2] < d) lo = mid; else hi = mid }
      var a = path[lo], b = path[hi]
      var f = b[2] === a[2] ? 0 : (d - a[2]) / (b[2] - a[2])
      return [traceMix(a[0], b[0], f), traceMix(a[1], b[1], f)]
    }

    function traceStroke(g, route, from, to) {
      g.beginPath()
      var head = traceAt(route, from)
      g.moveTo(head[0], head[1])
      for (var i = 0; i < route.path.length; i += 1) {
        var p = route.path[i]
        if (p[2] > from && p[2] < to) g.lineTo(p[0], p[1])
      }
      var tail = traceAt(route, to)
      g.lineTo(tail[0], tail[1])
      return tail
    }

    function traceDiamond(g, x, y, r) {
      g.beginPath()
      g.moveTo(x, y - r); g.lineTo(x + r, y); g.lineTo(x, y + r); g.lineTo(x - r, y)
      g.closePath()
    }

    function traceGlow(g, x, y, r, alpha) {
      if (alpha <= 0 || r <= 0) return
      var ramp = g.createRadialGradient(x, y, 0, x, y, r)
      ramp.addColorStop(0, traceRgba(alpha))
      ramp.addColorStop(.5, traceRgba(alpha * .38))
      ramp.addColorStop(1, traceRgba(0))
      g.fillStyle = ramp
      g.fillRect(x - r, y - r, 2 * r, 2 * r)
    }

    function traceRail(g, route, local, scale) {
      var f = traceClamp((local - route.from) / (route.to - route.from))
      if (f <= 0) return
      traceStroke(g, route, 0, route.length * f)
      g.lineWidth = 6 * scale; g.strokeStyle = traceRgba(.09); g.stroke()
      g.lineWidth = 2.2 * scale; g.strokeStyle = traceRgba(.71); g.stroke()
      g.lineWidth = .68 * scale; g.strokeStyle = TRACE_TINT; g.stroke()
    }

    function tracePacket(g, route, now, scale) {
      var f = (now - route.from) / (route.to - route.from)
      if (f < 0 || f > 1.35) return
      var head = route.length * f
      var tail = Math.max(0, head - 39 * scale), tip = Math.min(route.length, head)
      if (tip <= tail) return
      var end = traceStroke(g, route, tail, tip)
      g.lineWidth = 8 * scale; g.strokeStyle = traceRgba(.27); g.stroke()
      var begin = traceAt(route, tail)
      if (Math.sqrt((end[0] - begin[0]) * (end[0] - begin[0]) + (end[1] - begin[1]) * (end[1] - begin[1])) > .1) {
        var ramp = g.createLinearGradient(begin[0], begin[1], end[0], end[1])
        ramp.addColorStop(0, traceRgba(.06))
        ramp.addColorStop(.66, traceRgba(.8))
        ramp.addColorStop(1, TRACE_ICE)
        g.lineWidth = 2.8 * scale; g.strokeStyle = ramp; g.stroke()
      }
      if (f <= 1) {
        traceGlow(g, end[0], end[1], 11 * scale, .55)
        g.beginPath(); g.arc(end[0], end[1], 2.75 * scale, 0, TAU)
        g.fillStyle = TRACE_ICE; g.fill()
        g.lineWidth = .7 * scale; g.strokeStyle = TRACE_BLUE; g.stroke()
      }
    }

    function traceMarker(g, x, y, r, active, pulse, arrival) {
      if (active) traceGlow(g, x, y, r * 2.6, .36 + pulse * .31)
      if (arrival && active) {
        traceDiamond(g, x, y, r + 5); g.lineWidth = .95; g.strokeStyle = traceRgba(.45); g.stroke()
        if (pulse > 0) { traceDiamond(g, x, y, r + 9 + (1 - pulse) * 14); g.strokeStyle = traceRgba(pulse * .65); g.stroke() }
      }
      traceDiamond(g, x, y, r)
      if (active) {
        var facet = g.createLinearGradient(x - r, y - r, x + r, y + r)
        facet.addColorStop(0, TRACE_ICE); facet.addColorStop(.56, TRACE_TINT); facet.addColorStop(1, TRACE_BLUE)
        g.fillStyle = facet
      } else g.fillStyle = '#e8ece9'
      g.fill()
      g.lineWidth = active ? 1.4 : 1
      g.strokeStyle = active ? TRACE_BLUE : traceRgba(.40)
      g.stroke()
      if (active) { traceDiamond(g, x, y, Math.max(1.5, r * .30)); g.fillStyle = TRACE_ICE; g.fill() }
    }

    /**
     * 标签压在标记旁边。窄屏或贴边时把盒子整体挪回画布内，
     * 否则「发出回复」会被右下角的缩放条和画布边缘切掉。
     */
    function traceLabel(g, x, y, text, dy, active, w) {
      g.font = '600 13px "Microsoft YaHei",sans-serif'
      g.textAlign = 'center'; g.textBaseline = 'middle'
      var len = Math.ceil(g.measureText(text).width) + 14
      var half = len / 2 + 4
      var cx = typeof w === 'number' && w > half * 2 ? Math.max(half, Math.min(w - half, x)) : x
      g.fillStyle = '#e8ece9'
      g.fillRect(cx - len / 2, y + dy - 9, len, 18)
      g.strokeStyle = traceRgba(active ? .53 : .3); g.lineWidth = 1
      g.beginPath(); g.moveTo(cx - len / 2, y + dy - 9); g.lineTo(cx + len / 2, y + dy - 9); g.stroke()
      g.fillStyle = TRACE_DEEP
      g.fillText(text, cx, y + dy + 1)
    }

    /** 每条记忆被检索了几次：压在命中点上方，跟着命中点一起出现。 */
    function traceCount(g, x, y, value) {
      if (!value) return
      var text = '×' + value
      g.font = '600 11px "Cascadia Mono",Consolas,monospace'
      g.textAlign = 'center'; g.textBaseline = 'middle'
      var len = Math.ceil(g.measureText(text).width) + 10
      g.fillStyle = 'rgba(232,236,233,.94)'
      g.fillRect(x - len / 2, y - 7, len, 14)
      g.strokeStyle = traceRgba(.34); g.lineWidth = .9
      g.beginPath(); g.moveTo(x - len / 2, y - 7); g.lineTo(x + len / 2, y - 7); g.stroke()
      g.fillStyle = TRACE_DEEP
      g.fillText(text, x, y + 1)
    }

    function tracePulse(bursts, time, ms) {
      var out = 0
      for (var i = 0; i < bursts.length; i += 1) {
        var t = bursts[i]
        if (t >= time && t < time + (ms || 520)) out = Math.max(out, 1 - traceEase((t - time) / (ms || 520)))
      }
      return out
    }

    function traceReplay() {
      traceView.started = 0
      traceView.pausedAt = null
    }

    /**
     * 画这一帧。`layout` 是星图自己的分区结果，`screenPosition` 是它自己的投影，
     * 所以轨迹永远贴着当前缩放/拖拽走，不会各画各的。
     */
    function drawRecallTrace(g, w, h, t, layout, reps, screenPosition, v) {
      if (!v || !v.recallTrace || !layout || !layout.islands) return
      var familiar = layout.islands[4]
      if (!familiar || w < 1 || h < 1) return
      var reduced = !!v.reduced
      function point(n) { var p = screenPosition(n); return [p.x, p.y] }
      function world(x, y) { return [t.x + x * t.s, t.y + y * t.s] }
      var plan = traceRoute(layout, traceView.hits, point)
      var route = plan.list
      var small = w < 620 ? .72 : 1
      var margin = w < 620 ? 13 : 44
      var left = world(-62, 340), entry = world(76, 330)
      var right = world(1064, 502)
      left[0] = Math.max(margin, left[0])
      // 右端要避开右下角的缩放条（.scale 固定在 right:38px bottom:34px），
      // 否则终点和「发出回复」会被那块面板压住。
      right[0] = Math.min(w - margin - 16, right[0])
      right[1] = Math.min(right[1], h - (w < 620 ? 78 : 104))
      // 横坐标仍停在右边缘（左→右一笔走完的手感保留），
      // 但高度跟着最后一个命中走：原来钉死在右下角 (1064,502)，
      // 那正好是「05/熟悉的人」那一排字的地盘，线收在那儿看起来
      // 就像「什么都没查、直接走到熟悉的人那里回了」。
      if (route.length) {
        var tailHit = route[route.length - 1]
        var floor = h - (w < 620 ? 78 : 104)
        right[1] = Math.max(margin + 40 * small, Math.min(floor, tailHit.y - 18 * small))
      } else {
        // 这一轮没有命中：终点不往「熟悉的人」那边收，就顺着起点水平往右，
        // 画出来是一句「还没结果」，而不是一条指向某个人物的线。
        right[1] = left[1]
      }
      // 这一轮刚开头、检索还没落地：什么结论都别画，只留一句「正在检索」。
      // 直接画「没有检索到」会在每一句话刚开始的那几秒误伤。
      if (!route.length && traceView.pending) {
        g.save()
        traceMarker(g, left[0], left[1], 8 * small, true, 0, false)
        // 两端都留着：右端灰着，表示还没轮到它。只画一个起点会像「轨道断了」。
        traceMarker(g, right[0], right[1], 15 * small, false, 0, true)
        if (w >= 520) {
          traceLabel(g, left[0], left[1], '收到消息', 24, true, w)
          traceLabel(g, left[0], left[1], '正在检索记忆…', 54, false, w)
          traceLabel(g, right[0], right[1], '等待发出', -40, false, w)
        }
        g.restore()
        return
      }
      // 这一轮一条都没检索到：别画一条从收到直达发出的实线，
      // 那看起来就像「什么都没查、直接回了」。只留一条虚线加一句实话。
      if (!route.length) {
        // 还没等到任何一轮检索（刚重启、或这两天没聊过天）：不能画成一张死图，
        // 否则按了按钮看起来就是「没反应」。起点这里给它一口很慢的呼吸。
        var waiting = !traceView.started
        var breath = waiting ? .5 + .5 * Math.sin(performance.now() / 620) : 0
        g.save()
        g.lineCap = 'round'
        g.setLineDash([5 * small, 7 * small])
        g.strokeStyle = 'rgba(' + TRACE_RGB + ',' + (waiting ? (.16 + breath * .12) : .22) + ')'
        g.lineWidth = 1.1 * small
        g.beginPath()
        g.moveTo(left[0], left[1]); g.quadraticCurveTo((left[0] + right[0]) / 2, (left[1] + right[1]) / 2 + 26 * small, right[0], right[1])
        g.stroke()
        g.setLineDash([])
        if (waiting) traceGlow(g, left[0], left[1], 16 * small, .10 + breath * .22)
        traceMarker(g, left[0], left[1], 8 * small, true, breath, false)
        // 这一轮查过但一条都没命中时，画面上原来只有一条静止虚线，看起来就是「没开始画」。
        // 让一个很轻的点沿着这条虚线走一趟：看得见「查过了、只是没查到」。
        if (!waiting) {
          var sweep = (performance.now() % 2600) / 2600
          var ease = sweep * sweep * (3 - 2 * sweep)
          var mx = (left[0] + right[0]) / 2, my = (left[1] + right[1]) / 2 + 26 * small
          var inv = 1 - ease
          var dx = inv * inv * left[0] + 2 * inv * ease * mx + ease * ease * right[0]
          var dy = inv * inv * left[1] + 2 * inv * ease * my + ease * ease * right[1]
          traceGlow(g, dx, dy, 7 * small, .08 + .16 * Math.sin(Math.PI * sweep))
          g.beginPath(); g.arc(dx, dy, 2.2 * small, 0, TAU)
          g.fillStyle = TRACE_ICE; g.fill()
          g.strokeStyle = traceRgba(.55); g.lineWidth = 1; g.stroke()
        }
        traceMarker(g, right[0], right[1], 15 * small, false, 0, true)
        if (w >= 520) {
          traceLabel(g, left[0], left[1], '收到消息', 24, true, w)
          traceLabel(g, right[0], right[1], traceView.replied ? '发出回复' : '等待发出', -40, false, w)
          // 贴着起点往下放：右下方那块是群标（05/熟悉的人）和「07/随手笔记」的地盘，
          // 说明放中间会正好压在群名上。
          traceLabel(g, left[0], left[1], waiting ? '等待下一轮检索…' : '这一轮没有检索到记忆', 54, false, w)
        }
        g.restore()
        return
      }
      var net = traceNetwork(left, entry, route, right, t.s)
      var finish = net.finish, mergeAt = net.mergeAt
      var nowMs = performance.now()
      if (!traceView.started) traceView.started = nowMs
      var local = reduced ? finish + 1 : Math.max(0, (traceView.pausedAt || nowMs) - traceView.started)
      var bursts = []
      if (!reduced) {
        var index = Math.floor(local / TRACE_PERIOD)
        for (var i = Math.max(0, index - Math.ceil((finish + 1000) / TRACE_PERIOD)); i <= index; i += 1) bursts.push(local - i * TRACE_PERIOD)
      }
      g.save()
      g.lineCap = 'round'; g.lineJoin = 'round'
      net.edges.forEach(function (route) { traceRail(g, route, local, small) })
      bursts.forEach(function (when) { net.edges.forEach(function (route) { tracePacket(g, route, when, small) }) })
      var lit = new Set()
      net.junctions.forEach(function (item) {
        var key = item.p.join(':')
        if (local < item.at || lit.has(key)) return
        lit.add(key)
        var pulse = tracePulse(bursts, item.at, 365)
        traceGlow(g, item.p[0], item.p[1], 11 * small, .25 + pulse * .32)
        g.beginPath(); g.arc(item.p[0], item.p[1], 2.55 * small, 0, TAU)
        g.fillStyle = TRACE_ICE; g.fill()
        g.strokeStyle = TRACE_BLUE; g.lineWidth = 1; g.stroke()
      })
      var connected = 0
      var familiarId = plan.familiar ? plan.familiar.node.id : ''
      net.hits.forEach(function (item) {
        if (local < item.at) return
        connected += 1
        var pulse = tracePulse(bursts, item.at)
        var isHub = !!familiarId && item.id === familiarId
        // 命中「熟悉的人」的那一个画大一号：这条线是被他勾出来的，落点在他头上。
        traceMarker(g, item.p[0], item.p[1], (isHub ? 8.6 : 5.3) * small, true, pulse, false)
        traceCount(g, item.p[0], item.p[1] - (isHub ? 17 : 13) * small, traceView.counts[item.id])
      })
      traceMarker(g, left[0], left[1], 8 * small, true, tracePulse(bursts, 0, 520), false)
      // 右端只在「回复真的发出去了」之后才亮：检索发生过不等于已经回了。
      var sent = !!traceView.replied && local >= finish
      traceMarker(g, right[0], right[1], 15 * small, sent, tracePulse(bursts, finish, 720), true)
      if (w >= 520) {
        traceLabel(g, left[0], left[1], '收到消息', 24, true, w)
        // 标签抬到标记上方 40px：标记正落在「熟悉的人」群标那一行字上，
        // 贴太近会和群名叠在一起；再高一点下面才是干净的等高线。
        traceLabel(g, right[0], right[1], sent ? '发出回复' : '等待发出', -40, sent, w)
      }
      g.restore()
    }


    function drawField(g,w,h,dpr,scene,v,hover,selected,pointer,filter) {
      g.setTransform(dpr,0,0,dpr,0,0);g.globalAlpha=1
      // 纸面和细方格由 DOM 的 .grid-paper 画在 canvas 底下，这里只清空、不铺实底，
      // 否则一铺就把内框和 24px 方格整块盖死了
      g.clearRect(0,0,w,h)
      var t=fieldTransform(w,h,v), s=t.s, scale=v.fieldScale||1
      if (!scene) return
      var ink='#284cab', dark='#203b85', plate='#f3f5ef', muted='#a7b2bd'
      var reduced=!!v.reduced
      // 地形走世界坐标（要跟着相机缩放），点、群标、标签、连线、视场圈走屏幕坐标。
      // 分成两段画：这一段 px() 把屏幕像素换算成世界单位；切到屏幕段之后 pxScale=1。
      var pxScale=s
      function px(n){return n/pxScale}
      // 构造线开关要能真的变淡：所有描边都乘在这个基准上，别各自把 alpha 写死
      var baseA=1
      function strokeLine(x1,y1,x2,y2,color,alpha,width,dash){
        g.beginPath();g.moveTo(x1,y1);g.lineTo(x2,y2)
        g.strokeStyle=color;g.globalAlpha=alpha*baseA;g.lineWidth=px(width||1)
        if(dash)g.setLineDash([px(dash[0]),px(dash[1])]);else g.setLineDash([])
        g.stroke();g.setLineDash([]);g.globalAlpha=1
      }
      function pathOf(pts,color,alpha,width,fillClose){
        g.beginPath()
        for(var i=0;i<pts.length;i++){if(!i)g.moveTo(pts[i][0],pts[i][1]);else g.lineTo(pts[i][0],pts[i][1])}
        if(fillClose)g.closePath()
        g.strokeStyle=color;g.globalAlpha=alpha*baseA;g.lineWidth=px(width||1);g.stroke();g.globalAlpha=1
      }
      function curve(p0,p1,bow,color,alpha,width,dash){
        var mx=(p0[0]+p1[0])/2, my=(p0[1]+p1[1])/2-bow
        g.beginPath();g.moveTo(p0[0],p0[1]);g.quadraticCurveTo(mx,my,p1[0],p1[1])
        g.strokeStyle=color;g.globalAlpha=alpha*baseA;g.lineWidth=px(width||1)
        if(dash)g.setLineDash([px(dash[0]),px(dash[1])]);else g.setLineDash([])
        g.stroke();g.setLineDash([]);g.globalAlpha=1
      }
      function ringShape(cx,cy,r,phase){
        var pts=[]
        for(var j=0;j<=70;j++){
          var a=j/70*(TAU+.12), radius=r+Math.sin(a*3+phase)*1.6+Math.cos(a*7-phase)*.7
          pts.push([cx+Math.cos(a+phase)*radius,cy+Math.sin(a+phase)*radius])
        }
        return pts
      }
      function contourPts(cx,cy,rx,ry,rough,phase){
        var pts=[]
        for(var j=0;j<=90;j++){
          var a=j*Math.PI/45
          var r=1+rough*(.52*Math.sin(a*3+phase)+.24*Math.cos(a*7-phase)+.13*Math.sin(a*13+phase))
          var dx=rx*r*Math.cos(a), dy=ry*r*Math.sin(a)
          pts.push([cx+dx+dy*.36, cy+dy-dx*.25])
        }
        pts.push(pts[0].slice())
        return pts
      }
      /** 确认稿的 #hatch：6px 一条、逆时针 26 度、透明度 .19 的斜排线，裁剪在轮廓内。
          注意 pattern 里的 .19 还要再乘上一层轮廓自己的 .18，别按 .19 直接画，会糊成一片。 */
      function hatchFill(pts,isl,strokeAlpha){
        var tan=Math.tan(26*Math.PI/180), step=px(6/Math.cos(26*Math.PI/180))
        g.save()
        g.beginPath()
        for(var i=0;i<pts.length;i++){if(!i)g.moveTo(pts[i][0],pts[i][1]);else g.lineTo(pts[i][0],pts[i][1])}
        g.closePath();g.clip()
        g.strokeStyle=ink;g.globalAlpha=.19*(strokeAlpha==null?.18:strokeAlpha);g.lineWidth=px(1);g.beginPath()
        var y0=isl.y-isl.ry*1.9, y1=isl.y+isl.ry*1.9, x0=isl.x-isl.rx*1.8-tan*(y1-y0)
        // 方向和确认稿的 patternTransform="rotate(-26)" 一致：顺着 (0,1) 转 -26°，即自上而下往右偏
        for(var x=x0;x<isl.x+isl.rx*1.8;x+=step){
          g.moveTo(x,y0);g.lineTo(x+tan*(y1-y0),y1)
        }
        g.stroke();g.globalAlpha=1;g.restore()
      }
      function diamond(x,y,r,color,alpha,width,fill){
        g.beginPath();g.moveTo(x,y-r);g.lineTo(x+r,y);g.lineTo(x,y+r);g.lineTo(x-r,y);g.closePath()
        if(fill){g.fillStyle=fill;g.fill()}
        g.strokeStyle=color;g.globalAlpha=alpha;g.lineWidth=px(width||1);g.stroke();g.globalAlpha=1
      }
      function textLabel(txt,x,y,size,color,weight,alpha,anchor){
        g.font=(weight||600)+' '+px(size)+'px "Cascadia Mono",Consolas,"Microsoft YaHei",monospace'
        g.textAlign=anchor||'start';g.textBaseline='middle'
        g.globalAlpha=alpha==null?1:alpha;g.fillStyle=color;g.fillText(txt,x,y);g.globalAlpha=1
      }

      g.setTransform(dpr*s,0,0,dpr*s,dpr*t.x,dpr*t.y)
      g.globalAlpha=1
      // 标注用的浅色底：只给需要压住线条的文字用，不再整幅铺底

      // 构造线：不再画装饰网格，改成「显示全部记忆点 + 关联连线」的总开关
      var showAll = !!v.fieldLines

      // 手绘等高线：直接抄确认稿的 SVG path，用 canvas 的贝塞尔逐段还原，
      // 不要用二次曲线近似——那会让整条弧线偏移，和设计稿差出一条线的宽度
      function svgPath(d){
        var parts=String(d).match(/[MCSQLHVmcsqlhv]|-?\d*\.?\d+/g)||[]
        var i=0,cmd='',x=0,y=0,sx=0,sy=0,cx2=null,cy2=null
        function num(){return parseFloat(parts[i++])}
        g.beginPath()
        while(i<parts.length){
          if(/[MCSQLHVmcsqlhv]/.test(parts[i])){cmd=parts[i];i++}
          var rel=cmd===cmd.toLowerCase(), C=cmd.toUpperCase()
          if(C==='M'){var nx=num(),ny=num(); if(rel){nx+=x;ny+=y} x=nx;y=ny;sx=x;sy=y;g.moveTo(x,y);cx2=cy2=null;cmd=rel?'l':'L'}
          else if(C==='L'){var lx=num(),ly=num(); if(rel){lx+=x;ly+=y} x=lx;y=ly;g.lineTo(x,y);cx2=cy2=null}
          else if(C==='H'){var hx=num(); if(rel)hx+=x; x=hx;g.lineTo(x,y);cx2=cy2=null}
          else if(C==='V'){var vy=num(); if(rel)vy+=y; y=vy;g.lineTo(x,y);cx2=cy2=null}
          else if(C==='C'){
            var x1=num(),y1=num(),x2=num(),y2=num(),ex=num(),ey=num()
            if(rel){x1+=x;y1+=y;x2+=x;y2+=y;ex+=x;ey+=y}
            g.bezierCurveTo(x1,y1,x2,y2,ex,ey);cx2=x2;cy2=y2;x=ex;y=ey
          }
          else if(C==='S'){
            // S 的第一控制点是上一段第二控制点关于当前点的镜像
            var s2x=num(),s2y=num(),s3x=num(),s3y=num()
            if(rel){s2x+=x;s2y+=y;s3x+=x;s3y+=y}
            var rx=cx2==null?x:2*x-cx2, ry=cy2==null?y:2*y-cy2
            g.bezierCurveTo(rx,ry,s2x,s2y,s3x,s3y);cx2=s2x;cy2=s2y;x=s3x;y=s3y
          }
          else if(C==='Q'){
            var qx=num(),qy=num(),qe=num(),qey=num()
            if(rel){qx+=x;qy+=y;qe+=x;qey+=y}
            g.quadraticCurveTo(qx,qy,qe,qey);cx2=qx;cy2=qy;x=qe;y=qey
          }
          else { i+=1 }
        }
      }
      ;[
        {d:'M-65 501 C112 370 206 394 369 244 S613 28 820 116 S1014 183 1090 86',alpha:.20,width:.9},
        {d:'M-70 516 C112 385 216 393 374 247 S612 28 822 117 S1016 189 1092 98',alpha:.10,width:.7},
        {d:'M-65 430 C136 488 324 562 445 456 S631 220 761 206 Q861 193 1058 363',alpha:.32,width:2},
        {d:'M-65 437 C128 481 330 568 453 459 S642 218 761 209 Q876 198 1068 364',alpha:.12,width:1},
      ].forEach(function(sp){
        svgPath(sp.d)
        g.strokeStyle=ink;g.globalAlpha=sp.alpha;g.lineWidth=px(sp.width);g.stroke();g.globalAlpha=1
      })
      svgPath('M189 562 C371 568 637 575 852 487 Q944 448 1033 324')
      g.strokeStyle=ink;g.globalAlpha=.19;g.lineWidth=px(1);g.setLineDash([px(2),px(7)]);g.stroke();g.setLineDash([]);g.globalAlpha=1
      svgPath('M360 565h137l22-23m254-350 96-46h67')
      g.strokeStyle=ink;g.globalAlpha=.57;g.lineWidth=px(1);g.stroke();g.globalAlpha=1
      textLabel('INDEX / '+String(FIELD_NAMES.length).padStart(2,'0'),360,554,11,dark,500,.75)
      textLabel('N   + 24.6',866,136,11,dark,500,.75)

      // 网点云
      g.globalAlpha=.52
      ;[[133,373,48,21,-17],[434,310,69,40,-19],[666,229,63,29,-9],[530,484,52,26,-36],[880,394,62,25,-23]].forEach(function(e){
        g.save();g.translate(e[0],e[1]);g.rotate(e[4]*Math.PI/180)
        g.fillStyle=ink;g.globalAlpha=.10
        for(var yy=-e[3];yy<=e[3];yy+=5){for(var xx=-e[2];xx<=e[2];xx+=5){if((xx*xx)/(e[2]*e[2])+(yy*yy)/(e[3]*e[3])>1)continue;g.beginPath();g.arc(xx,yy,1.1,0,TAU);g.fill()}}
        g.restore()
      })
      g.globalAlpha=1

      var layout=fieldLayout(scene)
      // 普通虚线和悬停高亮共用真实绘制的群标，空岛没有连线端点。
      var hubLinks=fieldHubLinks(layout)
      hubLinks.forEach(function(pair){
        curve([pair[0].x,pair[0].y],[pair[1].x,pair[1].y],-33,ink,.30,1.15,[4,6])
      })

      // 岛：五层等高线，最外一圈用斜排线填充（照确认稿的 hatch）
      layout.islands.forEach(function(isl){
        if(!isl.count){
          if(fieldHubAvailable(isl,v.scope)){
            // 空区保留地形与空心入口，但没有记忆点或连线。
            pathOf(contourPts(isl.x,isl.y,isl.rx*.86,isl.ry*.63,.38,isl.i*3),ink,.16,.85,false)
            pathOf(contourPts(isl.x,isl.y,isl.rx*1.12,isl.ry*.86,.38,isl.i*3),ink,.12,.72,false)
          }
          return
        }
        for(var k=0;k<5;k++){
          var d=contourPts(isl.x,isl.y,isl.rx*(.64+k*.12),isl.ry*(.44+k*.105),.38,isl.i*3)
          if(k===4) hatchFill(d,isl,.18)
          pathOf(d,ink,k===2?.34:.18,k===2?1.15:.72,false)
        }
        strokeLine(isl.x-isl.rx*.73-7,isl.y+isl.ry*.36,isl.x-isl.rx*.73+7,isl.y+isl.ry*.36,ink,.30,.8)
        strokeLine(isl.x-isl.rx*.73,isl.y+isl.ry*.36-7,isl.x-isl.rx*.73,isl.y+isl.ry*.36+7,ink,.30,.8)
      })

      // 交互目标
      // 地形到此为止。下面全部是屏幕层：先把画布变换复位成 1:1 设备像素，
      // 这样 sx=t.x+n.x*s 这类屏幕坐标只投影一次，不再被 setTransform 二次缩放
      // （否则拖动和放大时点和画面不同步，标签也会被拉长）。
      g.setTransform(dpr,0,0,dpr,0,0)
      pxScale=1
      // 构造线开关 = 显示全部记忆点：把所有代表点一并纳入，不再按缩放采样
      var reps=showAll?allFieldReps(layout,filter):fieldRepresentatives(layout,filter,scale)
      // 轨迹上连着的命中点也要能选中/悬停：它们常常不在代表点采样里，
      // 只按 reps 判会让「点得开」之后仍然没有标签、圈和关联线，看着像点错了。
      var traceHits=v.recallTrace?new Set(traceView.hits||[]):null
      function focusable(id){return !!id&&(reps.has(id)||(traceHits&&traceHits.has(id)))}
      var pinned=selected?layout.byId.get(selected):null
      v.fieldPinnedId=pinned&&matchFilter(pinned.p,filter)?pinned.id:null
      var activeKey=selected||hover
      var activeNode=activeKey&&(focusable(activeKey)||activeKey===v.fieldPinnedId)?layout.byId.get(activeKey):null
      var fixed=v.fieldPinnedId&&activeNode&&activeNode.id===v.fieldPinnedId
      var pin=fixed&&v.fieldPin&&v.fieldPin.layout===layout&&v.fieldPin.id===activeNode.id&&v.fieldPin.filter===filter?v.fieldPin:null
      var linkedNodes=pin?pin.nodes:fieldLinkedNodes(layout,activeNode,reps)
      var personRelated=activeNode&&layout.personLinks.get(activeNode.id)
      v.fieldPin=fixed?(pin||{layout:layout,id:activeNode.id,filter:filter,nodes:linkedNodes}):null
      var linked=new Set(linkedNodes)
      var hoveredNode=hover?layout.byId.get(hover):null
      if(hoveredNode&&!(reps.has(hoveredNode.id)||(traceHits&&traceHits.has(hoveredNode.id)))&&hoveredNode!==activeNode&&!linked.has(hoveredNode))hoveredNode=null
      var activeHub=null
      if(typeof activeKey==='string'&&activeKey.indexOf('#hub:')===0){
        var hi=Number(activeKey.slice(5))
        var hub=layout.islands[hi]
        if(fieldHubAvailable(hub,v.scope))activeHub=hub
      }
      var offsets=fieldUpdateMotion(v,layout,t,filter,layout.dots.filter(function(n){return reps.has(n.id)||n===activeNode||linked.has(n)}),pointer,activeNode,hoveredNode,linked)
      function screenPosition(n){
        var offset=offsets.get(n.id)
        return {x:t.x+n.x*s+(offset?offset.x:0),y:t.y+n.y*s+(offset?offset.y:0)}
      }
      var scan=null
      if(pointer&&pointer.inside&&!v.fieldDragging){
        var magnet=v.fieldMagnet
        var snap=magnet&&magnet.layout===layout&&magnet.filter===filter&&magnet.x===t.x&&magnet.y===t.y&&magnet.s===t.s&&magnet.id===hover&&layout.byId.get(magnet.id)
        scan=snap?screenPosition(snap):{x:pointer.x,y:pointer.y}
      } else if(!v.fieldTouched&&!activeNode&&!activeHub){
        // 首帧就带一个默认视场圈（对应确认稿的 primed 状态），动过视图之后才撤掉
        scan={x:t.x+625*s,y:t.y+290*s}
      }
      v.hoverPoint=null

      if(activeHub){
        hubLinks.forEach(function(pair){
          if(pair[0]===activeHub)linked.add(pair[1])
          else if(pair[1]===activeHub)linked.add(pair[0])
        })
      }

      // 链接线
      if(activeNode||activeHub){
        var from=activeNode||activeHub
        linked.forEach(function(target){
          var origin=screenPosition(from), end=screenPosition(target)
          strokeLine(origin.x,origin.y,end.x,end.y,dark,.77,1.3,personRelated?[5,4]:null)
          g.beginPath();g.arc(end.x,end.y,px(5),0,TAU)
          g.strokeStyle=dark;g.globalAlpha=.8;g.lineWidth=px(1);g.stroke();g.globalAlpha=1
        })
      }

      // 点
      layout.dots.forEach(function(n){
        // 轨迹命中点平时由轨迹层自己画棱形，这里只在它被悬停/选中时才补一颗星点，
        // 否则开轨迹时整张星图会平白多出一层灰点。
        if(!reps.has(n.id)&&n!==activeNode&&n!==hoveredNode&&!linked.has(n))return
        var pos=screenPosition(n), sx=pos.x, sy=pos.y
        if(sx<-24||sx>w+24||sy<-24||sy>h+24)return
        var focused=n===activeNode||n===hoveredNode
        var is=focused||linked.has(n)
        // 悬停仍是 1.8 倍；地图缩放不改变点的屏幕尺寸。
        var r=px((scale<1.48?2.45:2.0)*(focused?1.8:1))
        var pa=is?1:scale<1.48?.81:.64
        g.globalAlpha=pa
        if(n.kind===2){
          diamond(sx,sy,r*1.25,dark,pa,.9,null)
        } else if(n.kind===1){
          g.beginPath();g.arc(sx,sy,r,0,TAU);g.fillStyle=plate;g.fill()
          g.strokeStyle=ink;g.lineWidth=px(.9);g.stroke()
        } else {
          g.beginPath();g.arc(sx,sy,r,0,TAU);g.fillStyle=ink;g.fill()
        }
        g.globalAlpha=1
      })

      // 构造线开启时：把有关联的记忆点两两连上线
      if(showAll){
        var relMap = {}
        layout.dots.forEach(function(n){ relMap[n.id]=n })
        ;(scene.relations||[]).forEach(function(rel){
          var a=relMap[rel.from], b=relMap[rel.to]
          if(!a||!b) return
          if(!matchFilter(a.p,filter)||!matchFilter(b.p,filter)) return
          var pa=screenPosition(a), pb=screenPosition(b)
          var col=REL_COLOR[rel.kind]||REL_COLOR.link
          strokeLine(pa.x,pa.y,pb.x,pb.y,col,.26,.6,[2,4])
        })
      }

      // 群中心菱形
      layout.islands.forEach(function(isl){
        var empty=!isl.count
        if(!fieldHubAvailable(isl,v.scope))return
        var sx=t.x+isl.x*s, sy=t.y+isl.y*s
        var is=activeHub===isl
        // 实心群标表示有记忆；空心菱形是区域入口，不是记忆点。
        if(empty){
          diamond(sx,sy,8,ink,is?1:.70,1.2,plate)
        } else {
          diamond(sx,sy,13,ink,.56,.9,plate)
          diamond(sx,sy,7,ink,1,1.1,plate)
          g.beginPath();g.arc(sx,sy,px(2.4),0,TAU);g.fillStyle=ink;g.fill()
        }
        if(scale<2.05){
          g.font='600 '+px(12)+'px "PingFang SC","Microsoft YaHei",sans-serif'
          var caption=fieldHubLabel(isl,sx,w)
          g.textAlign=caption.left?'right':'left';g.textBaseline='middle'
          g.globalAlpha=is?1:.86
          g.lineWidth=px(4);g.strokeStyle='rgba(232,236,233,.94)';g.strokeText(caption.text,caption.x,sy-10)
          g.fillStyle=dark;g.fillText(caption.text,caption.x,sy-10)
          g.globalAlpha=1
        }
      })

      // 锁定圈 + 标签
      if(activeNode||activeHub){
        var focus=activeNode||activeHub
        var pos=screenPosition(focus),fx=pos.x,fy=pos.y
        var grp=!!activeHub
        // 锁定圈的半径按屏幕像素固定（确认稿就是这么画的），不跟着缩放变大
        pathOf(ringShape(fx,fy,px(grp?26:15),.2),dark,.88,1.45,false)
        pathOf(ringShape(fx+1,fy-1,px(grp?30:19),.47),dark,.46,.8,false)
        var label
        if(grp) label=activeHub.name+' · '+activeHub.count+' 条'
        else label=(personRelated?'人物关联 · ':'')+(KIND_LABEL[activeNode.p.kind]||'记忆')+' / '+(activeNode.p.title||'（无题）')
        var right=fx<w-260
        var off=right?22:-22
        g.font='600 '+px(14)+'px "PingFang SC","Microsoft YaHei",sans-serif'
        g.textAlign=right?'left':'right';g.textBaseline='middle'
        var lx=clamp(fx+off,34,w-34), ly=clamp(fy+33,26,h-22)
        g.lineWidth=px(5);g.strokeStyle='rgba(232,236,233,.96)';g.strokeText(label,lx,ly)
        g.fillStyle=dark;g.fillText(label,lx,ly)
        v.hoverPoint={x:fx,y:fy}
      }

      // 视场扫描
      // 这一段现在和点、标签同处屏幕层，scan 本身就是屏幕坐标，直接用；
      // 以前把它换算成世界坐标是因为当时还在 setTransform 里画。
      if(scan&&!reduced){
        g.save();g.translate(scan.x,scan.y)
        pathOf(ringShape(0,0,px(75),.23),ink,.68,1.8,false)
        pathOf(ringShape(-px(2),px(1),px(78),.75),ink,.26,1,false)
        g.beginPath();g.arc(0,0,px(67),0,TAU);g.strokeStyle=ink;g.globalAlpha=.45;g.lineWidth=px(.8);g.setLineDash([px(2),px(5)]);g.stroke();g.setLineDash([]);g.globalAlpha=1
        strokeLine(-89,0,-69,0,ink,.78,1);strokeLine(69,0,89,0,ink,.78,1)
        strokeLine(0,-89,0,-69,ink,.78,1);strokeLine(0,69,0,89,ink,.78,1)
        strokeLine(-5,0,5,0,ink,.72,1);strokeLine(0,-5,0,5,ink,.72,1)
        g.font='600 '+px(11)+'px "PingFang SC","Microsoft YaHei",sans-serif'
        g.textAlign='left';g.textBaseline='middle'
        var lx2=clamp(58,-140,w-120), ly2=clamp(-63,-56,110)
        g.lineWidth=px(4);g.strokeStyle='rgba(232,236,233,.95)';g.strokeText('视场 / SCAN',lx2,ly2)
        g.fillStyle=dark;g.fillText('视场 / SCAN',lx2,ly2)
        g.restore()
      }
      g.setTransform(dpr,0,0,dpr,0,0)
      // 检索轨迹：在星图画完之后叠一层，只读 layout / screenPosition，不改任何已有绘制。
      if (v.recallTrace) {
        try {
          drawRecallTrace(g, w, h, t, layout, reps, screenPosition, v)
          traceView.failures = 0
        } catch (error) {
          // 单帧偶发失败不能把整层永久关掉（那看起来就是「轨道又连不上了」）。
          // 连续多帧都画不出来才收摊，避免每帧都抛错拖慢星图。
          traceView.failures = (traceView.failures || 0) + 1
          report('trace-throw', { message: String((error && error.message) || error), failures: traceView.failures })
          if (traceView.failures >= 3) v.recallTrace = false
        }
      }
    }

    function pick(canvas, width, height, scene, view, px, py, filter) {
      if (!scene) return null
      if (view.field) return pickField(width,height,scene,view,px,py,filter)
      syncView(view, width || canvas.clientWidth || 900, height || canvas.clientHeight || 700)
      var rSafe = (scene.params && scene.params.rSafe) || 1.2
      var rOut = (scene.params && scene.params.rOut) || 4.2
      var best = null
      var bestDistance = 26
      for (var i = 0; i < scene.planets.length; i += 1) {
        var planet = scene.planets[i]
        var position = orbitOf(planet, viewTime(view), rSafe, rOut)
        var point = project(view, position.x, position.y, position.z)
        var distance = Math.hypot(point.x - px, point.y - py)
        if (distance < Math.max(9, planet.size * point.scale * 1.5) && distance < bestDistance) {
          bestDistance = distance
          best = planet
        }
      }
      var people = (scene.core || []).filter(function (item) { return item.kind === 'person' })
      for (var k = 0; k < people.length; k += 1) {
        var person = people[k]
        var ppos = personOrbit(person, viewTime(view), rSafe, rOut)
        var ppoint = project(view, ppos.x, ppos.y, ppos.z)
        if (!ppoint) continue
        var pd = Math.hypot(ppoint.x - px, ppoint.y - py)
        if (pd < Math.max(12, personRadius(person) * ppoint.scale * 1.6) && pd < bestDistance) {
          bestDistance = pd
          best = person
        }
      }
      // pick promise：粉菱形也算可点
      var promises = (scene.promises || []).filter(function (item) { return !item.status || item.status === 'pending' })
      for (var q = 0; q < promises.length; q += 1) {
        var pr = promises[q]
        var pgot = promisePoint(view, pr, scene.now, 0.4, rOut)
        var pdist = Math.hypot(pgot.p.x - px, pgot.p.y - py)
        if (pdist < Math.max(14, 8 * pgot.p.scale) && pdist < bestDistance) {
          bestDistance = pdist
          best = { id: pr.id, kind: 'promise', promise: pr, title: pr.what || pr.title || '', size: 6 }
        }
      }
      var core = (scene.core || []).filter(function (item) { return item.kind !== 'person' })
      for (var j = 0; j < core.length; j += 1) {
        var item = core[j]
        var spot = orbitOf(coreDot(item), viewTime(view), 0.4, rOut)
        var spotPoint = project(view, spot.x, spot.y, spot.z)
        var spotDistance = Math.hypot(spotPoint.x - px, spotPoint.y - py)
        if (spotDistance < Math.max(8, item.size * spotPoint.scale * 1.6) && spotDistance < bestDistance) {
          bestDistance = spotDistance
          best = item
        }
      }
      return best
    }

    function viewTime(view) { return (view.time || 0) }

    /** 点上面那排数字，就把对应的行星亮起来（其他的压暗当背景） */
    function matchFilter(planet, filter) {
      if (!filter || filter === 'all') return true
      if (filter === 'episode') return planet.kind === 'episode'
      if (filter === 'document') return planet.kind === 'document'
      if (filter === 'person') return planet.kind === 'person'
      if (filter === 'promise') return planet.kind === 'promise'
      if (filter === 'persona' || filter === '人格与日记') return planet.kind === 'persona' || planet.kind === 'diary'
      if (filter === '安全区') return planet.zone === 'safe'
      if (filter === '消散区') return planet.zone === 'dissipating'
      if (filter === '旧日档案') return planet.zone === 'archive'
      if (filter === '遗忘灰烬') return planet.zone === 'dust'
      if (filter === 'safe') return planet.zone === 'safe'
      if (filter === 'dissipating') return planet.zone === 'dissipating'
      if (filter === 'archive') return planet.zone === 'archive'
      if (filter === 'dust') return planet.zone === 'dust'
      if (filter === 'forgotten') return Boolean(planet.forgotten)
      return true
    }

    function lakeRadius(rCore, rOut, zoom) {
      return Math.max(28, mapRadius(rCore, rOut) * zoom * 1.55)
    }

    function drawAtlas(g, width, height, dpr, scene, view, hoverId, selectedId, pointer, time, filter) {
      view.time = time
      syncView(view, width, height)
      view.hoverPoint = null
      var bp = view.blueprint
      var line = bp ? '#8aa1c9' : '#a3b7e5'
      var ink = bp ? '#284cab' : '#254998'
      var faint = bp ? '#dce5fa' : '#dce5fa'
      var cx = view.cx, cy = view.cy
      var params = (scene && scene.params) || {}
      var rOut = params.rOut || 4.2, rSafe = params.rSafe || 1.55, rCore = params.rCore || .4
      var radius = mapRadius(rOut, rOut) * view.zoom
      var lake = lakeRadius(rCore, rOut, view.zoom)
      var safe = mapRadius(rSafe, rOut) * view.zoom
      var coreHover = pointer.inside && Math.hypot(pointer.x - cx, pointer.y - cy) <= lake
      var guide = view.guide
      function circle(x, y, r, stroke, fill) {
        g.beginPath(); g.arc(x, y, Math.max(.5, r), 0, TAU)
        if (fill) { g.fillStyle = fill; g.fill() }
        if (stroke) { g.strokeStyle = stroke; g.stroke() }
      }
      function edge(x, y, a, b) { g.moveTo(x, y); g.lineTo(a, b) }
      function text(value, x, y, color, align, font) {
        g.textAlign = align || 'left'; g.font = font || '11px Consolas, "Microsoft YaHei", monospace'
        g.fillStyle = color; g.fillText(value, x, y)
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0)
      g.clearRect(0, 0, width, height)
      if (bp) {
        g.fillStyle = '#e8ece9'; g.fillRect(0, 0, width, height)
        g.beginPath()
        for (var x = cx % 24; x < width; x += 24) edge(x, 0, x, height)
        for (var y = cy % 24; y < height; y += 24) edge(0, y, width, y)
        g.strokeStyle = faint; g.stroke()
      }
      g.lineWidth = 1
      circle(cx, cy, radius, line, bp ? null : '#edf2ff')
      g.setLineDash([2, 4])
      circle(cx, cy, radius - 6, line)
      g.beginPath(); edge(cx - radius - 8, cy, cx + radius + 8, cy); edge(cx, cy - radius - 8, cx, cy + radius + 8)
      g.strokeStyle = line; g.stroke(); g.setLineDash([])
      circle(cx, cy, safe, guide === '安全区' ? ink : line)
      circle(cx, cy, (safe + radius) * .5, guide === '消散区' ? ink : line)
      if (guide === '遗忘灰烬') circle(cx, cy, radius + 5, ink)
      // —— 图纸模式：把安全区 / 消散区两块带画成看得见的区域，而不是两根等重细线 ——
      if (bp) {
        circle(cx, cy, safe, null, 'rgba(138,161,201,.16)')
        g.save()
        g.beginPath(); g.arc(cx, cy, radius, 0, TAU); g.arc(cx, cy, safe, 0, TAU, true); g.clip()
        g.beginPath()
        for (var hx = cx - radius; hx < cx + radius; hx += 10) edge(hx, cy - radius, hx + radius * 2, cy + radius)
        g.strokeStyle = 'rgba(138,161,201,.26)'; g.stroke(); g.restore()
        g.lineWidth = 2
        circle(cx, cy, safe, ink)
        circle(cx, cy, radius, ink)
        g.lineWidth = 1
        circle(cx, cy, safe - 5, line)
      }
      g.beginPath()
      for (var i = 0; i < 96; i++) {
        var a = i * TAU / 96, n = i % 8 === 0 ? 8 : 4
        edge(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius,
          cx + Math.cos(a) * (radius + n), cy + Math.sin(a) * (radius + n))
      }
      g.strokeStyle = line; g.stroke()
      circle(cx, cy, lake, bp ? '#9ab6f4' : '#3656a8', '#224bc4')
      circle(cx, cy, lake * .91, '#7496ec'); circle(cx, cy, lake * .73, '#6183dd')
      g.fillStyle = '#5376d8'; g.beginPath()
      for (var iy = 3; iy < lake * .9; iy += 5) {
        var span = Math.sqrt(lake * lake * .84 - iy * iy)
        for (var ix = -span; ix < span; ix += 5) g.rect(cx + ix, cy + iy, 1, 1)
      }
      g.fill()
      var lakeFocus = (coreHover && !hoverId) || guide === '记忆海'
      if (lakeFocus && !view.lakeFocus) view.lakeStart = performance.now()
      view.lakeFocus = lakeFocus
      if (lakeFocus) {
        var ripple = view.reduced ? 1 : Math.min(1, (performance.now() - view.lakeStart) / 430)
        circle(cx, cy, lake + 5, ink)
        if (ripple < 1) { g.globalAlpha = 1 - ripple; circle(cx, cy, lake + 6 + ripple * 17, ink); g.globalAlpha = 1 }
      }
      if (width > 370 && radius > 95) {
        if (!bp) {
          text('02 / 安全区', Math.min(width - 79, cx + safe * .84), cy - safe * .91 - 10, ink)
          text('03 / 消散区', Math.max(12, cx - radius * 1.03), cy + radius * .72 + 15, ink)
        }
        // 比例尺挪到缩放条左边：原来贴在右下角，正好被 HTML 的 ± 控件和卡片底边压住
        text(bp ? '轨道半径 / R' : '1 ORBIT UNIT', width - 190, height - 22, ink, 'right')
        g.beginPath(); edge(width - 274, height - 15, width - 190, height - 15)
        for (var tick = width - 274; tick <= width - 190; tick += 21) edge(tick, height - 12, tick, height - 18)
        g.strokeStyle = line; g.stroke()
      }
      if (!scene) {
        text('记忆海', cx, cy - 3, '#fff', 'center', 'bold 25px "Songti SC", SimSun, serif')
        text('近三天', cx, cy + 17, '#eef3ff', 'center')
        return
      }
      var points = new Map()
      var focus = null
      var focusId = hoverId || selectedId
      function mark(p, point, size, marker) {
        if (p.id === focusId) focus = { p: p, at: point }
        points.set(p.id, point)
        var active = matchFilter(p, filter) && (!guide || matchFilter(p, guide))
        g.globalAlpha = active || p.id === focusId ? (p.zone === 'dust' ? .53 : .95) : .19
        var color = bp ? '#315ac9' : (Math.hypot(point.x - cx, point.y - cy) < lake ? '#c6d8ff' : '#315ac9')
        if (marker === 'diamond') {
          g.beginPath(); g.moveTo(point.x, point.y - size); g.lineTo(point.x + size, point.y); g.lineTo(point.x, point.y + size)
          g.lineTo(point.x - size, point.y); g.closePath(); g.strokeStyle = color; g.stroke()
        } else circle(point.x, point.y, size, marker === 'open' ? color : null, marker === 'open' ? null : color)
        g.globalAlpha = 1
      }
      for (var p of scene.planets) {
        var pos = orbitOf(p, time, rSafe, rOut)
        var point = project(view, pos.x, pos.y, pos.z)
        var ghost = view.preview && view.preview.get(p.id)
        if (ghost && Math.abs(ghost.radius - p.radius) > .05) {
          var future = orbitOf(ghost, time, rSafe, rOut), fp = project(view, future.x, future.y, future.z)
          g.globalAlpha = p.id === focusId ? .9 : .26
          g.beginPath(); edge(point.x, point.y, fp.x, fp.y); g.strokeStyle = ink; g.stroke()
          circle(fp.x, fp.y, 2, ink); g.globalAlpha = 1
        }
        mark(p, point, clamp(p.size * .65, 1.4, 4), p.kind === 'document' ? 'open' : 'dot')
      }
      for (var item of scene.core) {
        var corePos = item.kind === 'person' ? personOrbit(item, time, rSafe, rOut) : orbitOf(coreDot(item), time, .4, rOut)
        mark(item, project(view, corePos.x, corePos.y, corePos.z), item.kind === 'person' ? 4 : 2, item.kind === 'person' ? 'diamond' : 'open')
      }
      for (var pr of scene.promises) {
        if (pr.status && pr.status !== 'pending') continue
        mark({ id: pr.id, kind: 'promise', title: pr.what || '约定' }, promisePoint(view, pr, scene.now, .4, rOut).p, 4, 'diamond')
      }
      text('记忆海', cx, cy - 3, '#fff', 'center', 'bold 25px "Songti SC", SimSun, serif')
      text('近三天', cx, cy + 17, '#eef3ff', 'center')
      // —— 图纸模式：安全区 / 消散区铭牌画在最后，压在点上面，保证读得清 ——
      if (bp && width > 370 && radius > 95) {
        var zoneCount = { safe: 0, dissipating: 0 }
        for (var zi = 0; zi < scene.planets.length; zi += 1) {
          var z = scene.planets[zi].zone
          if (z === 'safe') zoneCount.safe += 1
          else if (z === 'dissipating') zoneCount.dissipating += 1
        }
        var plate1 = '02 / 安全区', note1 = zoneCount.safe + ' 条 · 原文保留'
        var plate2 = '03 / 消散区', note2 = zoneCount.dissipating + ' 条 · 逐步压缩'
        g.font = '600 12.5px "Microsoft YaHei","PingFang SC",sans-serif'
        var bw1 = Math.max(g.measureText(plate1).width, g.measureText(note1).width * 0.94) + 20
        var bw2 = Math.max(g.measureText(plate2).width, g.measureText(note2).width * 0.94) + 20
        var bh = 36
        // 安全区：贴在安全环外侧左上，引线指回环上
        var ax = cx - safe * .72, ay = cy - safe * .80
        var bx1 = clamp(ax - bw1 * .5, 8, width - bw1 - 8), by1 = clamp(ay - bh - 12, 8, height - bh - 8)
        g.beginPath(); edge(ax, ay, clamp(ax, bx1 + 6, bx1 + bw1 - 6), by1 + bh); g.strokeStyle = ink; g.lineWidth = 1; g.stroke()
        g.fillStyle = 'rgba(232,236,233,.97)'; g.fillRect(bx1, by1, bw1, bh)
        g.strokeStyle = ink; g.strokeRect(bx1 + .5, by1 + .5, bw1 - 1, bh - 1)
        g.fillStyle = ink; g.fillRect(bx1, by1, 3, bh)
        text(plate1, bx1 + 10, by1 + 15, ink, 'left', '600 12.5px "Microsoft YaHei","PingFang SC",sans-serif')
        text(note1, bx1 + 10, by1 + 29, ink, 'left', '11px "Microsoft YaHei","PingFang SC",sans-serif')
        // 消散区：这块带子基本是空的，铭牌直接落在带中间，不用引线
        var midR = (safe + radius) * .5
        var ax2 = cx - midR * .70, ay2 = cy + midR * .70
        var bx2 = clamp(ax2 - bw2 * .5, 8, width - bw2 - 8), by2 = clamp(ay2 - bh * .5, 8, height - bh - 8)
        g.fillStyle = 'rgba(232,236,233,.97)'; g.fillRect(bx2, by2, bw2, bh)
        g.strokeStyle = ink; g.strokeRect(bx2 + .5, by2 + .5, bw2 - 1, bh - 1)
        g.fillStyle = ink; g.fillRect(bx2, by2, 3, bh)
        text(plate2, bx2 + 10, by2 + 15, ink, 'left', '600 12.5px "Microsoft YaHei","PingFang SC",sans-serif')
        text(note2, bx2 + 10, by2 + 29, ink, 'left', '11px "Microsoft YaHei","PingFang SC",sans-serif')
      }
      if (focus) {
        var fx = focus.at.x, fy = focus.at.y
        if (hoverId === focus.p.id) view.hoverPoint = focus.at
        if (view.atlasFocus !== focusId) { view.atlasFocus = focusId; view.lockStart = performance.now() }
        var phase = view.reduced ? 1 : Math.min(1, (performance.now() - view.lockStart) / 280)
        g.beginPath()
        for (var rel of scene.relations) {
          var other = rel.from === focusId ? points.get(rel.to) : rel.to === focusId ? points.get(rel.from) : null
          if (other) edge(fx, fy, other.x, other.y)
        }
        g.strokeStyle = line; g.stroke()
        circle(fx, fy, 8, ink)
        g.save(); g.translate(fx, fy); g.rotate(phase * Math.PI / 3); g.setLineDash([6, 4]); circle(0, 0, 13 + (1 - phase) * 8, ink); g.restore()
        if (selectedId === focusId || !pointer.inside) {
          var towardRight = fx < width - 108
          var tx = clamp(fx + (towardRight ? 54 : -54), 18, width - 18), ty = clamp(fy - 19, 43, height - 23)
          g.beginPath(); edge(fx + (towardRight ? 14 : -14), fy, tx, ty); g.strokeStyle = ink; g.stroke()
          text(String(focus.p.title || '档案').slice(0, 11), tx, ty - 6, ink, towardRight ? 'right' : 'left')
        }
      } else { view.atlasFocus = null }
      if (view.peek !== null && view.preview) text(view.peek === 0 && view.clock > 0 ? '对照 / 现在' : '预演 +' + view.peek + ' 天', 16, height - 16, ink)
    }

    function draw(context, width, height, dpr, scene, view, hoverId, selectedId, pointer, time, corePinned, filter) {
        if (view.classicSkin) { view.time = time; return classicInk(context, width, height, dpr, scene, view, hoverId, selectedId, pointer, filter, view.classicDark) }
      if (view.field) return drawField(context, width, height, dpr, scene, view, hoverId, selectedId, pointer, filter)
      if (view.flat) return drawAtlas(context, width, height, dpr, scene, view, hoverId, selectedId, pointer, time, filter)
      view.time = time
      syncView(view, width, height)
      context.setTransform(dpr, 0, 0, dpr, 0, 0)
      drawSky(context, width, height, time)
      if (!scene) return

      var rOut = (scene.params && scene.params.rOut) || 4.2
      var rSafe = (scene.params && scene.params.rSafe) || 1.2
      var rCore = (scene.params && scene.params.rCore) || 0.4
      view.zoom = view.zoom || zoomFor(width, height, rOut)

      // 每一层单独兜住：某一层画挂了也不许把恒星和行星一起藏掉
      var starRadius = Math.max(15, mapRadius(rCore, rOut) * view.zoom * 0.9)
      var hoveringCore = false
      if (pointer && typeof pointer.x === 'number') {
        hoveringCore = Math.hypot(pointer.x - view.cx, pointer.y - view.cy) < starRadius * 1.25
      }
      if (!hoveringCore && hoverId && scene.planets) {
        for (var pi = 0; pi < scene.planets.length; pi += 1) {
          if (scene.planets[pi].id === hoverId && scene.planets[pi].kind === 'persona') { hoveringCore = true; break }
        }
      }
      var coreLabel = hoveringCore || corePinned || selectedId === 'core:star'
      attempt('zones', function () { drawZones(context, view, rCore, rSafe, rOut) })
      computeFocus(scene, hoverId || selectedId)
      attempt('star', function () { drawStar(context, view, scene, time, rCore, rOut, coreLabel) })
      attempt('zoneclouds', function () { drawZoneClouds(context, view, scene, time, rOut) })
      attempt('spines', function () { drawZoneSpines(context, view, scene, time, rOut) })
      attempt('people', function () { drawPersonStars(context, view, scene, time, rSafe, rOut, hoverId, selectedId) })
      attempt('sea', function () { drawSeaDots(context, view, scene, time, hoverId, selectedId, rCore, rOut) })
      attempt('promises', function () { drawPromiseStars(context, view, scene, time, hoverId, selectedId, rCore, rOut) })
      attempt('heart', function () { drawHeart(context, view, scene, rCore, rOut) })
      attempt('core', function () { drawCoreDots(context, view, scene, time, rOut, hoverId, selectedId) })
      attempt('links', function () { drawLinks(context, view, scene, time, rSafe, rOut, filter, hoverId, selectedId) })
      attempt('spokes', function () { drawSpokes(context, view, scene, time, rSafe, rOut, filter, hoverId, selectedId) })
      attempt('planets', function () { drawPlanets(context, view, scene, time, hoverId, selectedId, rSafe, rOut, filter) })
    }

    var reportedLayers = {}
    function attempt(label, fn) {
      try {
        fn()
      } catch (error) {
        if (reportedLayers[label]) return
        reportedLayers[label] = true
        report('layer-throw', {
          layer: label,
          message: String((error && error.message) || error),
          stack: String((error && error.stack) || '').slice(0, 700),
        })
      }
    }

    var skyStars = null

    function skyStarTexture() {
      if (skyStars) return skyStars
      var size = 1024
      var canvas = document.createElement('canvas')
      canvas.width = size
      canvas.height = size
      var ctx = canvas.getContext('2d')
      var seed = 11
      ctx.globalCompositeOperation = 'lighter'
      for (var i = 0; i < 900; i += 1) {
        var x = rand01(seed++) * size
        var y = rand01(seed++) * size
        var bright = rand01(seed++)
        var alpha = 0.10 + bright * 0.55
        var r = 0.4 + bright * bright * 1.5
        var tint = bright > 0.86 ? '255,236,196' : (bright > 0.7 ? '196,224,255' : '226,236,255')
        ctx.fillStyle = 'rgba(' + tint + ',' + alpha.toFixed(3) + ')'
        ctx.beginPath()
        ctx.arc(x, y, r, 0, TAU)
        ctx.fill()
        if (bright > 0.94) {
          var glow = ctx.createRadialGradient(x, y, 0, x, y, 7)
          glow.addColorStop(0, 'rgba(255,255,255,0.35)')
          glow.addColorStop(1, 'rgba(255,255,255,0)')
          ctx.fillStyle = glow
          ctx.beginPath()
          ctx.arc(x, y, 7, 0, TAU)
          ctx.fill()
        }
      }
      skyStars = canvas
      return canvas
    }

    function drawSky(context, width, height, time) {
      var gradient = context.createLinearGradient(0, 0, 0, height)
      gradient.addColorStop(0, '#04060f')
      gradient.addColorStop(0.55, '#070c1a')
      gradient.addColorStop(1, '#0a0f20')
      context.fillStyle = gradient
      context.fillRect(0, 0, width, height)

      // 星空点缀：和边上一样的细星点，只是更密；整层极慢自转（40 分钟一圈）
      var spin = (time || 0) * 0.0026
      var cos = Math.cos(spin)
      var sin = Math.sin(spin)
      var cx0 = width / 2
      var cy0 = height / 2
      var reach = Math.max(width, height) * 0.78
      var seed = 7
      context.globalCompositeOperation = 'source-over'
      for (var i = 0; i < 720; i += 1) {
        var angle = rand01(seed++) * TAU
        var dist = Math.sqrt(rand01(seed++)) * reach
        var bx = Math.cos(angle) * dist
        var by = Math.sin(angle) * dist * 0.92
        var x = cx0 + bx * cos - by * sin
        var y = cy0 + bx * sin + by * cos
        if (x < -4 || y < -4 || x > width + 4 || y > height + 4) continue
        var bright = rand01(seed++)
        var alpha = 0.06 + bright * 0.3
        var size = 0.5 + bright * bright * 1.4
        var tint = bright > 0.9 ? '255,236,196' : (bright > 0.74 ? '196,224,255' : '190,214,255')
        context.fillStyle = 'rgba(' + tint + ',' + alpha.toFixed(3) + ')'
        context.fillRect(x, y, size, size)
      }
      context.globalCompositeOperation = 'source-over'

      // 薄雾：几团很大的冷白，绕着中心慢慢转，铺满整幅画面
      var hz = Math.min(width, height)
      var spin = (time || 0) * 0.0045
      context.globalCompositeOperation = 'lighter'
      for (var k = 0; k < 9; k += 1) {
        var ang = spin + (k / 9) * TAU
        var armR = hz * (0.16 + (k % 3) * 0.1)
        var bx = width / 2 + Math.cos(ang) * armR
        var by = height / 2 + Math.sin(ang) * armR * 0.82
        var br = hz * (0.42 + ((k * 7) % 5) * 0.06)
        var puff = context.createRadialGradient(bx, by, 0, bx, by, br)
        puff.addColorStop(0, 'rgba(206,226,255,0.055)')
        puff.addColorStop(0.45, 'rgba(170,200,255,0.026)')
        puff.addColorStop(1, 'rgba(140,170,255,0)')
        context.fillStyle = puff
        context.beginPath()
        context.arc(bx, by, br, 0, TAU)
        context.fill()
      }
      context.globalCompositeOperation = 'source-over'

      var halo = context.createRadialGradient(width / 2, height * 0.5, 0, width / 2, height * 0.5, Math.min(width, height) * 0.72)
      halo.addColorStop(0, 'rgba(90,120,215,0.16)')
      halo.addColorStop(0.45, 'rgba(40,60,130,0.05)')
      halo.addColorStop(1, 'rgba(0,0,0,0)')
      context.fillStyle = halo
      context.fillRect(0, 0, width, height)
    }

    function ellipse(context, view, r) {
      var ring = ringOf(view, r)
      context.beginPath()
      context.ellipse(view.cx, view.cy, ring.rx, ring.ry, 0, 0, TAU)
    }

    /** 盘面上任意角度、任意半径的一个点（用来画辐条和刻度） */
    function platePoint(view, radius, angle) {
      return project(view, Math.cos(angle) * radius, 0, Math.sin(angle) * radius)
    }

    /**
     * 星图底盘：同心圆 + 等分辐条 + 外圈刻度。
     * 这一层只负责「这是一张星图」的视觉语言，不承载任何数据。
     */
    function drawZones(context, view, rCore, rSafe, rOut) {
      var mSafe = mapRadius(rSafe, rOut)
      var mCore = mapRadius(rCore * 1.7, rOut)
      var edge = ringOf(view, rOut)

      context.save()

      // 盘面：中心一点点亮，向外化开，像被台灯照着的旧纸
      var plate = context.createRadialGradient(view.cx, view.cy, 0, view.cx, view.cy, Math.max(30, edge.rx))
      plate.addColorStop(0, 'rgba(62,92,168,0.13)')
      plate.addColorStop(0.55, 'rgba(34,56,116,0.07)')
      plate.addColorStop(1, 'rgba(8,14,32,0)')
      context.beginPath()
      context.ellipse(view.cx, view.cy, edge.rx, edge.ry, 0, 0, TAU)
      context.fillStyle = plate
      context.fill()

      // 同心圆：八等分，越外越淡
      context.lineWidth = 1
      for (var i = 1; i <= 8; i += 1) {
        var r = mapRadius((rOut * i) / 8, rOut)
        context.strokeStyle = 'rgba(150,176,232,' + (0.13 - i * 0.011).toFixed(3) + ')'
        context.setLineDash(i % 4 === 0 ? [] : [2, 6])
        ellipse(context, view, r)
        context.stroke()
      }
      context.setLineDash([])

      // 十二条辐条：从核心射到盘边，极淡
      for (var s = 0; s < 12; s += 1) {
        var angle = (s * TAU) / 12
        var near = platePoint(view, mCore * 0.9, angle)
        var far = platePoint(view, rOut, angle)
        context.strokeStyle = 'rgba(140,166,224,0.075)'
        context.lineWidth = 1
        context.beginPath()
        context.moveTo(near.x, near.y)
        context.lineTo(far.x, far.y)
        context.stroke()
      }

      // 外圈：实线盘边 + 每 5° 一格刻度，每 30° 一格长刻度
      context.strokeStyle = 'rgba(174,196,240,0.3)'
      context.lineWidth = 1
      ellipse(context, view, rOut)
      context.stroke()

      for (var t = 0; t < 72; t += 1) {
        var tickAngle = (t * TAU) / 72
        var major = t % 6 === 0
        var outer = platePoint(view, rOut, tickAngle)
        var inner = platePoint(view, rOut * (major ? 0.945 : 0.972), tickAngle)
        context.strokeStyle = major ? 'rgba(186,206,246,0.42)' : 'rgba(150,176,232,0.2)'
        context.lineWidth = major ? 1.2 : 1
        context.beginPath()
        context.moveTo(outer.x, outer.y)
        context.lineTo(inner.x, inner.y)
        context.stroke()
      }

      // 安全区：光的内圈
      var safeRing = ringOf(view, mSafe)
      var safeFill = context.createRadialGradient(view.cx, view.cy, 0, view.cx, view.cy, Math.max(20, safeRing.rx))
      safeFill.addColorStop(0, 'rgba(123,240,208,0.11)')
      safeFill.addColorStop(0.72, 'rgba(123,240,208,0.05)')
      safeFill.addColorStop(1, 'rgba(123,240,208,0.01)')
      context.beginPath()
      context.ellipse(view.cx, view.cy, safeRing.rx, safeRing.ry, 0, 0, TAU)
      context.fillStyle = safeFill
      context.fill()

      context.setLineDash([5, 7])
      context.lineWidth = 1
      context.strokeStyle = 'rgba(123,240,208,0.45)'
      ellipse(context, view, mSafe)
      context.stroke()

      context.setLineDash([3, 9])
      context.strokeStyle = 'rgba(255,159,122,0.45)'
      ellipse(context, view, rOut)
      context.stroke()
      context.setLineDash([])

      // 核心圈：淡淡一圈金线，标出「核」的范围
      context.strokeStyle = 'rgba(255,212,121,0.26)'
      ellipse(context, view, mCore)
      context.stroke()
      context.restore()

      // 环上的分区说明：跟着盘转的固定方位，字号小、不抢戏
      context.save()
      context.font = '10.5px "PingFang SC", "Microsoft YaHei", system-ui, sans-serif'
      context.fillStyle = 'rgba(123,240,208,0.55)'
      var safeLabel = platePoint(view, mSafe * 0.82, -Math.PI * 0.28)
      context.fillText('安全区 · 保持原文', safeLabel.x + 6, safeLabel.y - 4)
      context.fillStyle = 'rgba(255,159,122,0.52)'
      var outLabel = platePoint(view, rOut * 0.88, -Math.PI * 0.2)
      context.fillText('消散区 · 越远越模糊', outLabel.x + 6, outLabel.y - 4)
      context.restore()
    }

    /**
     * 星云贴图：一次画好（螺旋臂 + 软光斑 + 细碎星点），之后每帧只做一次 drawImage。
     * 直接用 canvas 逐帧画几百个渐变太贵，而且没法做出「云」的絮状感。
     */
    var nebulaCanvas = null

    /**
     * 星云贴图：一次性画成一张「旋涡星系」——亮核 + 两臂 + 撒开的星点，
     * 之后每帧只贴一次图并缓慢自转，像云在流动。
     */
    function nebulaTexture() {
      if (nebulaCanvas) return nebulaCanvas
      var size = 512
      var canvas = document.createElement('canvas')
      canvas.width = size
      canvas.height = size
      var ctx = canvas.getContext('2d')
      var mid = size / 2
      ctx.globalCompositeOperation = 'lighter'

      // 1) 核：白热的中心，往外化进冷蓝
      var core = ctx.createRadialGradient(mid, mid, 0, mid, mid, mid * 0.62)
      core.addColorStop(0, 'rgba(255,255,255,0.90)')
      core.addColorStop(0.10, 'rgba(238,246,255,0.62)')
      core.addColorStop(0.26, 'rgba(168,212,255,0.28)')
      core.addColorStop(0.55, 'rgba(118,158,255,0.10)')
      core.addColorStop(1, 'rgba(96,116,236,0)')
      ctx.fillStyle = core
      ctx.fillRect(0, 0, size, size)

      // 2) 旋臂：两主一辅，越往外越冷、越散
      var arms = [
        { n: 520, offset: 0, turn: 1.15, spread: 0.17 },
        { n: 440, offset: Math.PI, turn: 1.15, spread: 0.19 },
        { n: 240, offset: Math.PI * 0.55, turn: 0.95, spread: 0.3 },
      ]
      for (var ai = 0; ai < arms.length; ai += 1) {
        var arm = arms[ai]
        for (var i = 0; i < arm.n; i += 1) {
          var t = i / arm.n
          var jitter = (rand01(ai * 7919 + i * 131) - 0.5) * arm.spread * (1 - t * 0.45)
          var angle = arm.offset + t * arm.turn * TAU + jitter
          var radius = (0.05 + Math.pow(t, 0.82) * 0.95) * mid * 1.02 * (0.94 + rand01(ai * 31 + i * 7) * 0.12)
          var x = mid + Math.cos(angle) * radius
          var y = mid + Math.sin(angle) * radius * 0.97
          var color = t < 0.3 ? '#eaf6ff' : (t < 0.62 ? '#8fd4ff' : '#9a8bff')
          var blob = 2.5 + rand01(ai * 911 + i * 17) * 7.5
          var alpha = (0.10 + rand01(ai * 37 + i * 53) * 0.16) * (1 - t * 0.35)
          var spot = ctx.createRadialGradient(x, y, 0, x, y, blob)
          spot.addColorStop(0, hexA(color, alpha))
          spot.addColorStop(0.5, hexA(color, alpha * 0.45))
          spot.addColorStop(1, hexA(color, 0))
          ctx.fillStyle = spot
          ctx.beginPath()
          ctx.arc(x, y, blob, 0, TAU)
          ctx.fill()
        }
      }

      // 3) 星点：亮而小，沿着整张图撒开
      for (var st = 0; st < 420; st += 1) {
        var sx = mid + (rand01(st * 3.1 + 5) - 0.5) * size * 0.98
        var sy = mid + (rand01(st * 5.7 + 9) - 0.5) * size * 0.98
        var edge = Math.hypot(sx - mid, sy - mid) / mid
        if (edge > 0.99) continue
        var sr = 0.5 + rand01(st * 9.3) * 1.5
        ctx.fillStyle = hexA('#f4fbff', (0.3 + rand01(st * 2.3) * 0.55) * (1 - edge * 0.55))
        ctx.beginPath()
        ctx.arc(sx, sy, sr, 0, TAU)
        ctx.fill()
      }

      nebulaCanvas = canvas
      return canvas
    }
    function drawStar(context, view, scene, time, rCore, rOut, label) {
      var center = project(view, 0, 0, 0)
      var pulse = 1 + Math.sin(time * 1.6) * 0.035
      var radius = Math.max(15, mapRadius(rCore, rOut) * view.zoom * 0.9 * pulse)

      context.save()
      context.globalCompositeOperation = 'lighter'

      // 外圈：一层非常淡的冷雾，把云和黑暗接上
      var outer = context.createRadialGradient(center.x, center.y, 0, center.x, center.y, radius * 3.2)
      outer.addColorStop(0, 'rgba(170,215,255,0.045)')
      outer.addColorStop(0.35, 'rgba(135,175,255,0.022)')
      outer.addColorStop(1, 'rgba(110,140,240,0)')
      context.fillStyle = outer
      context.beginPath()
      context.arc(center.x, center.y, radius * 3.2, 0, TAU)
      context.fill()

      // 中间不再画星云图案：只留一层极淡的冷光，别遮住海里的记忆点
      var inner = context.createRadialGradient(center.x, center.y, 0, center.x, center.y, radius * 1.2)
      inner.addColorStop(0, 'rgba(190,220,255,0.05)')
      inner.addColorStop(1, 'rgba(140,180,250,0)')
      context.fillStyle = inner
      context.beginPath()
      context.arc(center.x, center.y, radius * 1.2, 0, TAU)
      context.fill()

      // 恒星现在是「记忆海」，人格粒子不再落在里面——它们作为核心小点在 drawCoreDots 里画
      context.restore()

      // 人设文本：平时不显示，鼠标压到核上或点中人格核才浮出来
      if (label) {
        context.save()
        context.font = '12px "PingFang SC", "Microsoft YaHei", system-ui, sans-serif'
        context.textAlign = 'center'
        var text = DISPLAY_NAME + ' · 近三天'
        var boxWidth = context.measureText(text).width + 20
        var boxHeight = 24
        var boxX = center.x - boxWidth / 2
        var boxY = center.y + radius * 1.15
        context.fillStyle = 'rgba(10,14,28,0.82)'
        context.beginPath()
        if (typeof context.roundRect === 'function') {
          context.roundRect(boxX, boxY, boxWidth, boxHeight, 12)
        } else {
          context.rect(boxX, boxY, boxWidth, boxHeight)
        }
        context.fill()
        context.strokeStyle = 'rgba(168,208,255,0.5)'
        context.lineWidth = 1
        context.stroke()
        context.fillStyle = 'rgba(224,240,255,0.95)'
        context.fillText(text, center.x, boxY + 16)
        context.restore()
      }
    }

    var REL_COLOR = { relationship: '#ffd479', impression: '#ff9f7a', mention: '#7bf0d0', link: '#9fb4e0' }

    /** 现在被「点/指」的那颗，以及与它直接相连的邻居——它们一起亮、一起停 */
    var focusIds = {}

    function computeFocus(scene, focusId) {
      focusIds = {}
      if (!focusId) return
      focusIds[focusId] = 'self'
      var relations = scene.relations || []
      for (var i = 0; i < relations.length; i += 1) {
        var rel = relations[i]
        if (rel.from === focusId) focusIds[rel.to] = rel.kind
        else if (rel.to === focusId) focusIds[rel.from] = rel.kind
      }
      for (var j = 0; j < scene.planets.length; j += 1) {
        var planet = scene.planets[j]
        if (!planet.session) continue
        var focus = null
        for (var k = 0; k < scene.planets.length; k += 1) {
          if (scene.planets[k].id === focusId) { focus = scene.planets[k]; break }
        }
        if (focus && planet.session === focus.session) focusIds[planet.id] = focusIds[planet.id] || 'session'
      }
    }

    function inFocus(id) { return !!focusIds[id] }

    /**
     * 星座线：
     *   1) 手写的关系（人物↔人物、记忆↔人物、记忆↔记忆）
     *   2) 同一次会话里前后相邻的对话，连成一条星链
     */
    function drawLinks(context, view, scene, time, rSafe, rOut, filter, hoverId, selectedId) {
      var map = {}
      for (var i = 0; i < scene.planets.length; i += 1) map[scene.planets[i].id] = scene.planets[i]

      var focusId = hoverId || selectedId
      if (!focusId) return

      context.save()
      context.globalCompositeOperation = 'lighter'

      var relations = scene.relations || []
      for (var r = 0; r < relations.length; r += 1) {
        var rel = relations[r]
        var from = map[rel.from]
        var to = map[rel.to]
        if (!from || !to) continue
        var pf = orbitOf(from, time, rSafe, rOut)
        var pt = orbitOf(to, time, rSafe, rOut)
        var a = project(view, pf.x, pf.y, pf.z)
        var b = project(view, pt.x, pt.y, pt.z)
        var touches = rel.from === focusId || rel.to === focusId || inFocus(rel.from) || inFocus(rel.to)
        if (!touches) continue
        var color = REL_COLOR[rel.kind] || REL_COLOR.link
        context.strokeStyle = hexA(color, 0.42 + rel.strength * 0.45)
        context.lineWidth = rel.kind === 'mention' ? 0.6 : 1
        context.beginPath()
        context.moveTo(a.x, a.y)
        context.lineTo(b.x, b.y)
        context.stroke()
      }

      // 会话星链
      var chains = {}
      for (var c = 0; c < scene.planets.length; c += 1) {
        var planet = scene.planets[c]
        if (!planet.session) continue
        if (!chains[planet.session]) chains[planet.session] = []
        chains[planet.session].push(planet)
      }
      var sessionKeys = Object.keys(chains)
      for (var s = 0; s < sessionKeys.length; s += 1) {
        var chain = chains[sessionKeys[s]]
        if (chain.length < 2) continue
        chain.sort(function (x, y) { return (x.createdAt || 0) - (y.createdAt || 0) })
        context.strokeStyle = 'rgba(150,176,232,0.085)'
        context.lineWidth = 0.6
        context.beginPath()
        for (var k = 0; k < chain.length; k += 1) {
          var position = orbitOf(chain[k], time, rSafe, rOut)
          var point = project(view, position.x, position.y, position.z)
          if (k === 0) context.moveTo(point.x, point.y)
          else context.lineTo(point.x, point.y)
        }
        context.stroke()
      }
      context.restore()

      // 关系上的标签：只有鼠标放到这两端、或者点开其中一颗时才写出来
      context.save()
      context.font = '11px "PingFang SC", "Microsoft YaHei", system-ui, sans-serif'
      context.textAlign = 'center'
      for (var q = 0; q < relations.length; q += 1) {
        var item = relations[q]
        if (!item.label) continue
        var near = item.from === hoverId || item.to === hoverId || item.from === selectedId || item.to === selectedId
        if (!near) continue
        var pf2 = map[item.from] ? orbitOf(map[item.from], time, rSafe, rOut) : null
        var pt2 = map[item.to] ? orbitOf(map[item.to], time, rSafe, rOut) : null
        if (!pf2 || !pt2) continue
        var a2 = project(view, pf2.x, pf2.y, pf2.z)
        var b2 = project(view, pt2.x, pt2.y, pt2.z)
        context.fillStyle = hexA(REL_COLOR[item.kind] || REL_COLOR.link, 0.72)
        context.fillText(item.label.slice(0, 10), (a2.x + b2.x) / 2, (a2.y + b2.y) / 2 - 5)
      }
      context.restore()
    }

    /** 核心小点比恒星亮面稍外一圈，不然会被核光盖住 */
    var CORE_DOT_SCALE = 1.32

    /** 复制一份、把轨道半径放大一点（orbitOf 要用到 phase/uid，不能只挑两个字段）*/
    function coreDot(item) {
      var copy = {}
      for (var key in item) copy[key] = item[key]
      copy.radius = (Number(item.radius) || 0.36) * CORE_DOT_SCALE
      return copy
    }

    /** 核心里的那圈小点：人格、记忆、日记，点开就能看 */
    function drawCoreDots(context, view, scene, time, rOut, hoverId, selectedId) {
      var items = scene.core || []
      if (!items.length) return
      context.save()
      for (var i = 0; i < items.length; i += 1) {
        var item = items[i]
        if (item.kind === 'person') continue
        var position = orbitOf(coreDot(item), time, 0.4, rOut)
        var point = project(view, position.x, position.y, position.z)
        var radius = Math.max(1.5, item.size * point.scale * 0.42)
        var active = item.id === hoverId || item.id === selectedId
        var sprite = spriteFor(item.color)
        var box = radius * 4.2
        context.globalAlpha = active ? 1 : 0.82
        context.drawImage(sprite, point.x - box / 2, point.y - box / 2, box, box)
        context.fillStyle = hexA(mixHex(item.color, '#ffffff', 0.5), active ? 1 : 0.9)
        context.beginPath()
        context.arc(point.x, point.y, Math.max(1.1, radius * 0.72), 0, TAU)
        context.fill()
        if (active) {
          context.globalAlpha = 1
          context.strokeStyle = hexA(item.color, 0.9)
          context.lineWidth = 1
          context.beginPath()
          context.arc(point.x, point.y, radius * 2.6, 0, TAU)
          context.stroke()
        }
      }
      context.globalAlpha = 1
      context.restore()
    }

    /** 人物：记忆海里的一颗红五星。聊得越久它越大、越亮 */
    var PERSON_COLOR = '#ff5f6d'
    function personRadius(item) {
      var uses = Number(item.uses) || 0
      return 5.2 + Math.min(4.4, Math.log1p(uses) * 1.6)
    }
    function personOrbit(item, time, rSafe, rOut) {
      var h = Math.abs(hashStr(String(item.id || 'p')))
      var slot = 0.34 + ((h % 1000) / 1000) * 0.5          // 记忆海里，别贴边
      var radius = rSafe * slot
      var angle = (time * 0.02) + ((h % 6283) / 1000)
      var lift = Math.sin(angle * 1.7 + h) * 0.05
      return orbitPointFromPolar ? orbitPointFromPolar(angle, radius, lift) : { x: Math.cos(angle) * radius, y: lift, z: Math.sin(angle) * radius }
    }
    function drawStar5(context, x, y, r, rot) {
      context.beginPath()
      for (var i = 0; i < 10; i += 1) {
        var angle = rot + (Math.PI / 5) * i - Math.PI / 2
        var rad = i % 2 === 0 ? r : r * 0.44
        var px = x + Math.cos(angle) * rad
        var py = y + Math.sin(angle) * rad
        if (i === 0) context.moveTo(px, py)
        else context.lineTo(px, py)
      }
      context.closePath()
    }
    function drawPersonStars(context, view, scene, time, rSafe, rOut, hoverId, selectedId) {
      var people = (scene.core || []).filter(function (item) { return item.kind === 'person' })
      if (!people.length) return
      context.save()
      for (var i = 0; i < people.length; i += 1) {
        var item = people[i]
        var position = personOrbit(item, time, rSafe, rOut)
        var point = project(view, position.x, position.y, position.z)
        if (!point) continue
        var active = item.id === hoverId || item.id === selectedId
        var radius = personRadius(item) * point.scale * (active ? 1.18 : 1)
        var sprite = spriteFor(PERSON_COLOR)
        var box = radius * 7
        context.globalAlpha = active ? 0.95 : 0.5
        context.drawImage(sprite, point.x - box / 2, point.y - box / 2, box, box)
        context.globalAlpha = 1
        // 五角星本体
        context.fillStyle = hexA(mixHex(PERSON_COLOR, '#fff2f3', active ? 0.55 : 0.35), 0.96)
        drawStar5(context, point.x, point.y, radius * 1.15, time * 0.25)
        context.fill()
        context.strokeStyle = hexA(PERSON_COLOR, active ? 1 : 0.75)
        context.lineWidth = active ? 1.4 : 0.9
        context.stroke()
        if (active) {
          context.strokeStyle = hexA(PERSON_COLOR, 0.55)
          context.lineWidth = 1
          context.beginPath()
          context.arc(point.x, point.y, radius * 2.4, 0, TAU)
          context.stroke()
        }
      }
      context.restore()
    }

    /**
     * 心：围着恒星的一圈九维刻度 + 一层随心境变色的光。
     * 数据来自 qq-bridge 的 state/heart.json（她真实的心情），没有就整块跳过。
     */
    function drawHeart(context, view, scene, rCore, rOut) {
      var heart = scene && scene.heart
      if (!heart || !heart.drives) return
      var center = project(view, 0, 0, 0)
      var base = mapRadius(rCore, rOut) * view.zoom
      var color = HEART_COLORS[heart.mode] || '#ffd479'

      context.save()
      context.globalCompositeOperation = 'lighter'
      // 心境色薄雾：平静金、委屈暖橙、害怕冷蓝、回避灰
      var haze = context.createRadialGradient(center.x, center.y, base * 0.6, center.x, center.y, base * 2.6)
      haze.addColorStop(0, hexA(color, 0.16))
      haze.addColorStop(1, hexA(color, 0))
      context.fillStyle = haze
      context.beginPath()
      context.arc(center.x, center.y, base * 2.6, 0, TAU)
      context.fill()

      // 九维刻度：每根的长度就是这个维度的当前值
      var inner = base * 1.3
      for (var i = 0; i < DRIVE_ORDER.length; i += 1) {
        var key = DRIVE_ORDER[i][0]
        var value = Math.max(0, Math.min(100, Number(heart.drives[key]) || 0))
        var angle = -Math.PI / 2 + (i / DRIVE_ORDER.length) * TAU
        var len = base * 0.16 + base * 0.55 * (value / 100)
        var x1 = center.x + Math.cos(angle) * inner
        var y1 = center.y + Math.sin(angle) * inner
        var x2 = center.x + Math.cos(angle) * (inner + len)
        var y2 = center.y + Math.sin(angle) * (inner + len)
        context.strokeStyle = hexA(DRIVE_ORDER[i][2], 0.5 + (value / 100) * 0.45)
        context.lineWidth = Math.max(2, base * 0.05)
        context.lineCap = 'round'
        context.beginPath()
        context.moveTo(x1, y1)
        context.lineTo(x2, y2)
        context.stroke()
      }
      context.restore()
    }

    /** 从恒星射向每颗行星的细线：还连着，说明这条记忆还调得回来 */
    /**
     * 辐条：只给「正在看的那一颗」画一条指向恒星的线。
     * 以前给每颗都画，两百多条射线把盘面糊成一团。
     */
    function drawSpokes(context, view, scene, time, rSafe, rOut, filter, hoverId, selectedId) {
      context.save()
      context.globalCompositeOperation = 'lighter'
      var center = project(view, 0, 0, 0)
      for (var i = 0; i < scene.planets.length; i += 1) {
        var planet = scene.planets[i]
        if (planet.zone === 'dust') continue
        var active = planet.id === hoverId || planet.id === selectedId
        if (!active) continue
        if (filter !== 'all' && !matchFilter(planet, filter)) continue
        var position = orbitOf(planet, time, rSafe, rOut)
        var point = project(view, position.x, position.y, position.z)
        var strength = planet.zone === 'core' ? 0.3 : planet.zone === 'safe' ? 0.16 : 0.07
        context.strokeStyle = hexA(planet.color, strength * (0.5 + planet.retention * 0.5))
        context.lineWidth = planet.zone === 'core' ? 1 : 0.7
        context.beginPath()
        context.moveTo(center.x, center.y)
        context.lineTo(point.x, point.y)
        context.stroke()
      }
      context.restore()
    }

    /** 被鼠标指到 / 被选中的那颗停下来：记住那一刻的时间，用它画，离开就恢复 */
    var frozenAt = {}

    function orbitTimeFor(id, time, active) {
      if (active) {
        if (!(id in frozenAt)) frozenAt[id] = time
        return frozenAt[id]
      }
      if (id in frozenAt) delete frozenAt[id]
      return time
    }

    /** 极坐标 → 世界坐标（lift 是盘面起伏） */
    function orbitPointFromPolar(angle, radius, lift) {
      return { x: Math.cos(angle) * radius, y: lift, z: Math.sin(angle) * radius }
    }

    /** 每个区一团淡淡的星云，像星系里的一片恒星云 */
    var zoneCloudCache = {}

    function drawZoneClouds(context, view, scene, time, rOut) {
      var bands = scene.zoneBands
      if (!bands) return
      context.save()
      context.globalCompositeOperation = 'lighter'
      Object.keys(bands).forEach(function (zone) {
        var band = bands[zone]
        if (!band || !band.count) return
        var key = zone + ':' + band.count
        var blobs = zoneCloudCache[key]
        if (!blobs) {
          blobs = []
          var count = Math.min(26, 10 + Math.round(band.count / 12))
          for (var i = 0; i < count; i += 1) {
            var t = rand01(hashStr(zone + ':ct' + i))
            var angle = rand01(hashStr(zone + ':ca' + i)) * TAU
            var r = band.inner + (band.outer - band.inner) * (0.15 + t * 0.85)
            blobs.push({
              angle: angle,
              radius: r,
              lift: (rand01(hashStr(zone + ':cl' + i)) - 0.5) * 0.16,
              size: 0.22 + rand01(hashStr(zone + ':cs' + i)) * 0.3,
              alpha: 0.05 + rand01(hashStr(zone + ':co' + i)) * 0.07,
            })
          }
          zoneCloudCache[key] = blobs
        }
        for (var j = 0; j < blobs.length; j += 1) {
          var blob = blobs[j]
          var spin = blob.angle + time * 0.012
          var position = orbitPointFromPolar(spin, blob.radius, blob.lift)
          var point = project(view, position.x, position.y, position.z)
          var puff = Math.max(18, blob.size * rOut * view.zoom * 0.16)
          var sprite = spriteFor(band.color)
          context.globalAlpha = blob.alpha
          context.drawImage(sprite, point.x - puff / 2, point.y - puff / 2, puff, puff)
        }
      })
      context.globalAlpha = 1
      context.restore()
    }

    /** 区与区之间的主干连线：中心 → 安全区 → 消散区 → 灰烬，几条极淡的弧 */
    function drawZoneSpines(context, view, scene, time, rOut) {
      var bands = scene.zoneBands
      if (!bands) return
      context.save()
      context.globalCompositeOperation = 'lighter'
      context.lineWidth = 1
      var spokes = 6
      for (var i = 0; i < spokes; i += 1) {
        var angle = (i / spokes) * TAU + time * 0.01
        var chain = [
          { r: 0.1, lift: 0 },
          { r: (bands.safe.inner + bands.safe.outer) / 2, lift: 0.02 },
          { r: (bands.dissipating.inner + bands.dissipating.outer) / 2, lift: 0.06 },
        ]
        context.strokeStyle = 'rgba(150,190,255,0.05)'
        context.beginPath()
        for (var k = 0; k < chain.length; k += 1) {
          var point = project(view, Math.cos(angle) * chain[k].r, chain[k].lift, Math.sin(angle) * chain[k].r)
          if (k === 0) context.moveTo(point.x, point.y)
          else context.lineTo(point.x, point.y)
        }
        context.stroke()
      }
      context.restore()
    }

    /**
     * 记忆海：近三天的记忆沉在星云里跟着转。
     * 半径按「收录顺序」排——越早越靠中心，越晚越靠外沿。
     */
    function drawSeaDots(context, view, scene, time, hoverId, selectedId, rCore, rOut) {
      var now = Date.now()
      var sea = []
      for (var i = 0; i < scene.planets.length; i += 1) {
        var planet = scene.planets[i]
        if (planet.kind === 'person' || planet.kind === 'promise') continue
        var at = Number(planet.createdAt) || 0
        if (planet.kind === 'knowledge') continue
        if (at > 0 && now - at <= SEA_WINDOW_MS) sea.push(planet)
      }
      if (!sea.length) return
      sea.sort(function (a, b) { return (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0) })

      var center = project(view, 0, 0, 0)
      var cloud = Math.max(15, mapRadius(rCore, rOut) * view.zoom * 0.9) * 2.2
      var span = sea.length > 1 ? sea.length - 1 : 1

      context.save()
      context.globalCompositeOperation = 'lighter'
      for (var j = 0; j < sea.length; j += 1) {
        var item = sea[j]
        var t = j / span
        var radius = cloud * (0.16 + t * 0.72)
        var spin = time * 0.05 + rand01(hashStr(item.id + ':sa')) * TAU
        var lift = (rand01(hashStr(item.id + ':sl')) - 0.5) * radius * 0.22
        var point = project(view, Math.cos(spin) * radius, lift, Math.sin(spin) * radius)
        var active = item.id === hoverId || item.id === selectedId
        var related = !active && inFocus(item.id)
        var size = active ? 3.2 : (related ? 2.4 : 1.9)
        var alpha = active ? 1 : 0.62
        context.fillStyle = hexA(mixHex(item.color || '#a8d0ff', '#ffffff', 0.7), alpha)
        context.beginPath()
        context.arc(point.x, point.y, size, 0, TAU)
        context.fill()
        if (active) {
          context.strokeStyle = hexA(item.color || '#a8d0ff', 0.8)
          context.lineWidth = 1
          context.beginPath()
          context.arc(point.x, point.y, size * 2.6, 0, TAU)
          context.stroke()
        }
      }
      context.restore()
    }

    /** 约定：粉菱形，越临期越靠里；点了就打开约定面板 */
    var PROMISE_COLOR = '#ff8fb0';
    function promiseOrbit(item, now) {
      var id = String(item.id || '')
      var due = Number(item.dueAt) || 0
      var left = due ? Math.max(0, due - now) : 0
      var t = due ? Math.min(1, left / (7 * 24 * 3600 * 1000)) : 0.6
      var radius = 0.34 + t * 0.42
      var spin = rand01(hashStr(id + ':pa')) * TAU + (now % 100000) * 0.00002
      return { angle: spin, radius: radius, lift: (rand01(hashStr(id + ':pl')) - 0.5) * 0.1 }
    }
    function promisePoint(view, item, now, rCore, rOut) {
      var o = promiseOrbit(item, now)
      // 落进「记忆海」里。注意这里是世界坐标：project() 自己会乘 zoom，
      // 早先按像素算半径再喂给 project，等于放大两次，星星被扔到画布外了。
      var cloud = Math.max(0.16, mapRadius(rCore, rOut) * 0.9) * 2.2
      var r = cloud * (0.58 + o.radius * 0.42)
      return { p: project(view, Math.cos(o.angle) * r, o.lift * cloud * 0.3, Math.sin(o.angle) * r), r: r * (view.zoom || 1) }
    }
    function drawPromiseStars(context, view, scene, time, hoverId, selectedId, rCore, rOut) {
      var list = (scene && scene.promises) || []
      if (!list.length) return
      var now = Date.now()
      context.save()
      context.globalCompositeOperation = 'lighter'
      for (var i = 0; i < list.length; i += 1) {
        var item = list[i]
        if (item.status && item.status !== 'pending') continue
        var got = promisePoint(view, item, now, rCore, rOut)
        var point = got.p
        var active = item.id === hoverId || item.id === selectedId
        var size = active ? 8.4 : 6.4
        // 深色底衬：粉菱形常常落在亮核附近，不加这层会被白光吃掉
        var plate = context.createRadialGradient(point.x, point.y, 0, point.x, point.y, size * 2.6)
        plate.addColorStop(0, 'rgba(8,11,20,0.82)')
        plate.addColorStop(0.55, 'rgba(8,11,20,0.55)')
        plate.addColorStop(1, 'rgba(8,11,20,0)')
        context.fillStyle = plate
        context.beginPath()
        context.arc(point.x, point.y, size * 2.6, 0, TAU)
        context.fill()
        var glow = context.createRadialGradient(point.x, point.y, 0, point.x, point.y, size * 3.4)
        glow.addColorStop(0, hexA(PROMISE_COLOR, active ? 0.55 : 0.34))
        glow.addColorStop(1, hexA(PROMISE_COLOR, 0))
        context.fillStyle = glow
        context.beginPath()
        context.arc(point.x, point.y, size * 3.4, 0, TAU)
        context.fill()
        context.fillStyle = hexA(active ? '#ffd7e3' : PROMISE_COLOR, active ? 1 : 0.9)
        context.beginPath()
        context.moveTo(point.x, point.y - size)
        context.lineTo(point.x + size * 0.72, point.y)
        context.lineTo(point.x, point.y + size)
        context.lineTo(point.x - size * 0.72, point.y)
        context.closePath()
        context.fill()
        context.strokeStyle = 'rgba(20,10,18,0.75)'
        context.lineWidth = 1.6
        context.stroke()
        if (active) {
          context.strokeStyle = hexA('#ffffff', 0.72)
          context.lineWidth = 1.2
          context.beginPath()
          context.arc(point.x, point.y, size * 2.2, 0, TAU)
          context.stroke()
        }
      }
      context.restore()
    }

    function drawPlanets(context, view, scene, time, hoverId, selectedId, rSafe, rOut, filter) {
      // 远的先画
      var ordered = scene.planets.slice().sort(function (a, b) {
        var pa = orbitOf(a, time, rSafe, rOut)
        var pb = orbitOf(b, time, rSafe, rOut)
        return project(view, pb.x, pb.y, pb.z).depth - project(view, pa.x, pa.y, pa.z).depth
      })

      var filtering = filter && filter !== 'all'

      context.save()
      var hoverPoint = null
      for (var i = 0; i < ordered.length; i += 1) {
        var planet = ordered[i]
        var active = planet.id === hoverId || planet.id === selectedId
        var related = !active && inFocus(planet.id)
        var position = orbitOf(planet, orbitTimeFor(planet.id, time, active || related), rSafe, rOut)
        var point = project(view, position.x, position.y, position.z)
        if (planet.id === hoverId) hoverPoint = { x: point.x, y: point.y }
        var matched = matchFilter(planet, filter)
        var alpha = 0.34 + planet.retention * 0.66
        if (planet.zone === 'dust') alpha = 0.2 + planet.retention * 0.25
        if (active) alpha = 1
        if (filtering && !matched) alpha *= 0.16

        // 平时就是一颗微亮的小星点；只有指到 / 选中时才亮起来、变大
        var dot = Math.max(1.1, planet.size * point.scale * 0.34)
        if (filtering && matched) dot *= 1.2
        if (active) dot *= 1.9
        if (related) dot *= 1.35
        var lit = hexA(mixHex(planet.color, '#ffffff', 0.85), active ? 1 : (related ? Math.min(1, alpha + 0.3) : Math.min(0.92, alpha * 0.9)))

        // 彗尾：沿轨道往前推一串时刻，连成一条「头亮尾淡」的带子。
        // 两层叠加：外层宽而虚（彗发的辉光），内层窄而实（尾芯），合起来才像照片里的彗星。
        // 只有正在飞（没被悬停冻住）的星才拖尾——停下还拖尾会像故障。
        if (!active && !related && dot >= 1.35 && alpha > 0.34) {
          var TRAIL_N = 10
          var TRAIL_DT = 0.09
          var trailBase = orbitTimeFor(planet.id, time, false)
          var trailPts = []
          for (var tk = TRAIL_N; tk >= 0; tk -= 1) {
            var tp = orbitOf(planet, trailBase - tk * TRAIL_DT, rSafe, rOut)
            trailPts.push(project(view, tp.x, tp.y, tp.z))
          }
          var trailHead = mixHex(planet.color, '#ffffff', 0.72)
          var trailTail = mixHex(planet.color, '#dbe8ff', 0.24)
          context.save()
          context.lineCap = 'round'
          context.lineJoin = 'round'
          var first = trailPts[0]
          var last = trailPts[trailPts.length - 1]
          // 一次画完一整条：用「尾→头」的线性渐变代替逐段上色，
          // 既不会断成小线段，也把 stroke 调用从 20 次/颗降到 2 次/颗。
          var grad = context.createLinearGradient(first.x, first.y, last.x, last.y)
          grad.addColorStop(0, hexA(trailTail, 0))
          grad.addColorStop(0.45, hexA(trailTail, alpha * 0.16))
          grad.addColorStop(0.82, hexA(trailHead, alpha * 0.55))
          grad.addColorStop(1, hexA(trailHead, alpha * 0.9))
          context.beginPath()
          context.moveTo(first.x, first.y)
          for (var gi = 1; gi < trailPts.length; gi += 1) context.lineTo(trailPts[gi].x, trailPts[gi].y)
          // 外层彗发：宽、软
          context.strokeStyle = grad
          context.globalAlpha = 0.5
          context.lineWidth = Math.max(1.6, dot * 3.1)
          context.stroke()
          // 内层尾芯：窄、亮
          context.globalAlpha = 1
          context.lineWidth = Math.max(0.7, dot * 1.05)
          context.stroke()
          context.restore()
        }

        // 平时也带一圈很淡的光，鼠标指上去才亮起来
        var sprite = spriteFor(planet.color)
        var box = dot * (active ? 9 : 6.5)
        context.globalAlpha = active ? 0.98 : 0.3
        context.drawImage(sprite, point.x - box / 2, point.y - box / 2, box, box)
        context.globalAlpha = 1

        context.fillStyle = lit
        context.beginPath()
        context.arc(point.x, point.y, active ? dot * 1.5 : dot, 0, TAU)
        context.fill()

        if (active) {
          context.strokeStyle = hexA(planet.color, 0.78)
          context.lineWidth = 1
          context.beginPath()
          context.arc(point.x, point.y, dot * 3.4, 0, TAU)
          context.stroke()
        }
      }
      context.restore()
      view.hoverPoint = hoverPoint

      // 名字只在鼠标放上去、或者点开某颗星时才出现（否则一百多颗星会糊成一片）
      context.save()
      context.font = '11.5px "PingFang SC", "Microsoft YaHei", system-ui, sans-serif'
      context.textAlign = 'left'
      for (var j = 0; j < ordered.length; j += 1) {
        var item = ordered[j]
        var isActive = item.id === selectedId || item.id === hoverId
        if (!isActive) continue
        var position2 = orbitOf(item, orbitTimeFor(item.id, time, true), rSafe, rOut)
        var point2 = project(view, position2.x, position2.y, position2.z)
        var text = item.title || ''
        if (text.length > 20) text = text.slice(0, 20) + '…'
        context.shadowColor = 'rgba(0,0,0,0.85)'
        context.shadowBlur = 6
        context.fillStyle = 'rgba(255,255,255,0.98)'
        context.fillText(text, point2.x + 10, point2.y + 3)
        context.shadowBlur = 0
      }
      context.restore()
    }

    // ---------- 样式 ----------
    var CSS = [
      '.ms-root{position:relative;box-sizing:border-box;width:100%;height:100%;min-height:520px;overflow:hidden;background:#04060f;',
      'font-family:"PingFang SC","Microsoft YaHei",system-ui,sans-serif;color:#dbe6ff;z-index:0}',
      '.ms-canvas{position:absolute;inset:0;width:100%;height:100%;display:block;cursor:grab;touch-action:none}',
      '.ms-canvas:active{cursor:grabbing}',

      '.ms-head{position:absolute;left:26px;top:24px;right:26px;pointer-events:none}',
      '.ms-root[data-ms-full="1"] .ms-head{top:16px}',
      '.ms-brand{display:flex;align-items:center;gap:9px}',
      '.ms-brand-dot{width:9px;height:9px;border-radius:50%;background:#ffd479;box-shadow:0 0 14px #ffd479}',
      '.ms-brand-name{font-size:17px;font-weight:600;letter-spacing:2px;color:#fff3d8}',
      '.ms-brand-sub{font-size:11px;color:#7f8aa8;letter-spacing:1px}',
      '.ms-lead{margin:9px 0 0;max-width:560px;font-size:12px;line-height:1.7;color:#8794b4}',
      '.ms-hud{display:flex;flex-wrap:wrap;gap:8px;margin-top:11px;font-size:11.5px;color:#7f8aa8;pointer-events:auto}',
      '.ms-hud b{color:#dfe9ff;font-weight:600;margin-left:4px}',
      '.ms-hud-chip{display:inline-flex;align-items:center;gap:6px;appearance:none;cursor:pointer;',
      'border:1px solid rgba(120,140,190,0.22);background:rgba(12,18,34,0.55);color:#93a1c0;',
      'font-size:11.5px;padding:4px 10px;border-radius:20px;letter-spacing:.5px}',
      '.ms-hud-chip:hover{border-color:rgba(150,180,255,0.5);background:rgba(20,30,52,0.8)}',
      '.ms-hud-chip-on{background:rgba(24,36,64,0.92);box-shadow:0 0 16px rgba(90,130,220,0.22)}',
      '.ms-hud-dot{width:6px;height:6px;border-radius:50%;flex:0 0 auto}',
      '.ms-scope{display:inline-flex;align-items:center;gap:9px;margin-top:12px;padding:4px 14px 4px 11px;',
      'border-radius:20px;cursor:pointer;border:1px solid rgba(120,140,190,0.18);background:rgba(10,16,30,0.45);',
      'width:max-content;pointer-events:auto;position:relative;z-index:4;transition:background .18s,border-color .18s}',
      '.ms-scope:hover{background:rgba(120,160,220,0.12);border-color:rgba(160,190,240,0.35)}',
      '.ms-scope .ms-brand-dot{width:8px;height:8px}',
      '.ms-scope .ms-brand-name{font-size:15px;letter-spacing:2px}',
      '.ms-scope .ms-brand-sub{font-size:10.5px;opacity:.7}',
      '.ms-scope-btn{display:none}',
      '.ms-hearts{display:inline-flex;gap:6px}',
      '.ms-hud-heart{border-color:rgba(120,200,220,0.4)}',
      '.ms-hud-heart.is-open{background:rgba(24,44,64,0.95);box-shadow:0 0 16px rgba(120,220,220,0.25)}',

      '.ms-radar-card{width:640px;max-width:calc(100vw - 60px);border-radius:16px;',
      'background:linear-gradient(180deg,rgba(12,22,38,0.97),rgba(8,14,26,0.98));',
      'border:1px solid rgba(120,170,200,0.28);box-shadow:0 24px 70px rgba(0,0,0,.62);padding:16px 18px 12px}',
      '.ms-radar-head{display:flex;align-items:center;gap:10px;margin-bottom:6px}',
      '.ms-radar-title{font-size:15px;font-weight:600;letter-spacing:1px}',
      '.ms-radar-mode{font-size:12px;color:#8fa3c2;border:1px solid rgba(120,150,200,0.28);',
      'border-radius:12px;padding:2px 9px}',
      '.ms-radar-tabs{margin-left:auto;display:flex;gap:4px}',
      '.ms-radar-body{display:flex;gap:18px;align-items:center}',
      '.ms-radar-svg{flex:0 0 auto;display:block}',
      '.ms-radar-list{list-style:none;margin:0;padding:0;flex:1 1 auto;display:flex;flex-direction:column;gap:6px}',
      '.ms-radar-list li{display:flex;align-items:center;gap:8px;font-size:11.5px;color:#a9b8d4}',
      // 2026-11-19：每一维改成「一行 + 可展开的用法」，平常只是一行，点开才长出说明
      '.ms-radar-row{flex-direction:column;align-items:stretch;gap:0;cursor:pointer;border-radius:6px;padding:1px 3px;margin:0 -3px;transition:background .16s}',
      '.ms-radar-row:hover{background:rgba(120,170,220,0.09)}',
      '.ms-radar-row.is-open{background:rgba(120,170,220,0.12)}',
      '.ms-radar-line{display:flex;align-items:center;gap:8px}',
      '.ms-radar-note-line{padding:5px 0 4px 42px;display:flex;flex-direction:column;gap:3px}',
      '.ms-radar-note-line p{margin:0;font-size:11px;line-height:1.5;color:rgba(190,208,232,0.62);display:flex;gap:6px}',
      '.ms-radar-note-line p i{flex:none;font-style:normal;font-size:10px;color:rgba(160,182,210,0.5);min-width:12px}',
      '.ms-radar-note-line p.is-on{color:#e8f1fb}',
      '.ms-radar-note-line p.is-on i{color:var(--court-color,#7fe3e0)}',
      '.ms-radar-row.is-live .ms-radar-name::after{content:"·";margin-left:3px;color:var(--court-color,#7fe3e0)}',
      '.ms-radar-name{width:34px;flex:0 0 auto;color:#c6d5ee}',
      '.ms-radar-bar{flex:1 1 auto;height:5px;border-radius:3px;background:rgba(120,150,200,0.14);overflow:hidden}',
      '.ms-radar-bar i{display:block;height:100%;border-radius:3px;opacity:.8}',
      '.ms-radar-list b{width:24px;text-align:right;color:#e3ecff;font-weight:600}',
      '.ms-hud-promise{cursor:pointer;font:inherit;color:#ffd0dd;border-color:rgba(255,143,176,0.5)}',
      '.ms-core-section{margin-bottom:14px}',
      '.ms-core-section-title{font-size:12.5px;color:rgba(214,232,248,0.9);margin-bottom:6px}',
      '.ms-mini{font-size:11.5px;padding:4px 9px;border-radius:8px;background:rgba(20,34,52,0.9);border:1px solid rgba(140,190,220,0.28);color:#cfe3f5;cursor:pointer}',
      '.ms-mini-add{margin-top:6px}',
      '.ms-promise{display:flex;gap:9px;align-items:flex-start;padding:8px 0;border-bottom:1px solid rgba(140,190,220,0.1)}',
      '.ms-promise-dot{width:8px;height:8px;border-radius:50%;margin-top:6px;flex:none}',
      '.ms-promise-main{flex:1;min-width:0}',
      '.ms-promise-what{font-size:12.5px;color:#e8f1fb;line-height:1.5;word-break:break-word}',
      '.ms-promise-meta{font-size:11px;color:rgba(214,232,248,0.55);margin-top:2px}',
      '.ms-promise-ops{display:flex;gap:6px;flex:none}',
      '.ms-radar-history{margin-top:6px;display:flex;flex-direction:column;gap:8px}',
      '.ms-spark{display:flex;align-items:center;gap:10px}',
      '.ms-spark-svg{background:rgba(10,18,32,0.55);border:1px solid rgba(140,190,220,0.18);border-radius:8px}',
      '.ms-spark-legend{display:flex;flex-direction:column;gap:3px;font-size:11px;opacity:0.85}',
      '.ms-radar-empty{font-size:12px;color:rgba(214,232,248,0.55);padding:6px 0}',
      '.ms-slider-row{display:flex;align-items:center;gap:10px}',
      '.ms-slider-time{font-size:11.5px;color:rgba(214,232,248,0.8);min-width:86px;font-variant-numeric:tabular-nums}',
      '.ms-slider{flex:1;accent-color:#7fe3e0;height:4px}',
      '.ms-slider-now{font-size:11.5px;padding:4px 9px;border-radius:8px;background:rgba(20,34,52,0.9);border:1px solid rgba(140,190,220,0.28);color:#cfe3f5;cursor:pointer}',
      '.ms-radar-note{margin:8px 2px 0;font-size:11px;color:#7c8aa8;line-height:1.6}',
      '.ms-x{margin-left:2px;background:none;border:none;color:#8ea0be;font-size:18px;cursor:pointer;line-height:1}',
      '.ms-x:hover{color:#fff}',

      '.ms-legend{position:absolute;left:24px;bottom:96px;width:238px;pointer-events:none}',
      '.ms-legend-title{font-size:11px;letter-spacing:2px;color:#7d88a6;margin-bottom:9px}',
      '.ms-legend-title2{margin-top:16px}',
      '.ms-legend ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:9px}',
      '.ms-legend li{display:flex;gap:10px;align-items:flex-start;font-size:12px;color:#c5d2ee}',
      '.ms-legend-row{pointer-events:auto;border-radius:9px;padding:5px 8px 5px 6px;margin:-3px -8px -3px -6px;transition:background .16s ease,border-color .16s ease;border:1px solid transparent}',
      '.ms-legend-row.is-clickable{cursor:pointer}',
      '.ms-legend-row.is-clickable:hover{background:rgba(120,150,210,.10);border-color:rgba(140,170,225,.22)}',
      '.ms-legend-row.is-on{background:rgba(140,170,225,.14);border-color:rgba(160,195,255,.4)}',
      '.ms-legend-row.is-clickable:hover b{color:#fff}',
      '.ms-legend-row.is-clickable::after{content:"›";margin-left:auto;color:#5d688a;font-size:14px;line-height:1;padding-left:4px}',
      '.ms-legend-row.is-on::after{color:#cfe0ff}',
      '.ms-legend b{display:block;font-weight:500;color:#e6eeff;font-size:12px}',
      '.ms-legend em{display:block;font-style:normal;font-size:11px;color:#7a86a4;margin-top:2px;line-height:1.5}',
      '.ms-ring-dot{width:7px;height:7px;border-radius:50%;margin-top:5px;flex:0 0 auto}',
      '.ms-levels li{align-items:center;gap:8px;color:#9fabc9}',
      '.ms-level-bar{display:inline-block;height:3px;border-radius:2px;flex:0 0 auto}',
      '.ms-level-bar.l0{width:34px;background:#ffd479}',
      '.ms-level-bar.l1{width:26px;background:#ffc98d}',
      '.ms-level-bar.l2{width:19px;background:#ffb07a}',
      '.ms-level-bar.l3{width:12px;background:#ff9f7a}',
      '.ms-level-bar.l4{width:6px;background:#8b93b8}',

      '.ms-toast{position:absolute;left:50%;bottom:86px;transform:translateX(-50%);display:inline-flex;align-items:center;gap:9px;',
      'padding:10px 18px;border-radius:12px;background:rgba(16,22,38,0.96);border:1px solid rgba(255,212,121,0.45);',
      'color:#ffe9b8;font-size:13px;box-shadow:0 10px 34px rgba(0,0,0,0.55);z-index:9;pointer-events:none;',
      'animation:ms-toast-in .18s ease-out}',
      '.ms-toast-dot{width:7px;height:7px;border-radius:50%;background:#ffd479;box-shadow:0 0 10px #ffd479}',
      '@keyframes ms-toast-in{from{opacity:0;transform:translate(-50%,8px)}to{opacity:1;transform:translate(-50%,0)}}',      '.ms-btn-primary{border-color:rgba(255,212,121,0.5);color:#ffe9b8}',
      '.ms-toolbar{position:absolute;left:24px;right:24px;bottom:22px;display:flex;align-items:center;gap:10px;flex-wrap:wrap;pointer-events:auto;z-index:6}',
      '.ms-btn{appearance:none;border:1px solid rgba(120,140,190,0.28);background:rgba(14,22,40,0.82);',
      'color:#cfdcff;font-size:12px;padding:7px 13px;border-radius:9px;cursor:pointer;letter-spacing:.5px}',
      '.ms-btn:hover{border-color:rgba(150,180,255,0.5);background:rgba(22,34,60,0.9)}',
      '.ms-btn-on{border-color:rgba(255,212,121,0.45);color:#ffe6b0}',
      '.ms-btn-primary{border-color:rgba(123,240,208,0.45);color:#a8f7e4}',
      '.ms-btn-danger{border-color:rgba(255,120,120,0.4);color:#ffb3b3}',
      '.ms-timetravel{display:flex;align-items:center;gap:6px;padding:3px 8px;border-radius:10px;',
      'background:rgba(12,18,34,0.72);border:1px solid rgba(110,130,180,0.18)}',
      '.ms-tt-label{font-size:11px;color:#7d88a6;letter-spacing:1px;margin-right:2px}',
      '.ms-chip{appearance:none;border:0;background:transparent;color:#93a0be;font-size:11.5px;padding:4px 8px;',
      'border-radius:7px;cursor:pointer}',
      '.ms-chip:hover{color:#dfe9ff;background:rgba(90,120,200,0.18)}',
      '.ms-chip-on{background:rgba(255,212,121,0.16);color:#ffe1a8}',

      '.ms-state{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;gap:10px;',
      'font-size:13px;color:#93a0be;letter-spacing:1px}',
      '.ms-state-error{color:#ff9d9d}',
      '.ms-spinner{width:14px;height:14px;border-radius:50%;border:2px solid rgba(255,212,121,0.25);',
      'border-top-color:#ffd479;animation:ms-spin .8s linear infinite}',
      '@keyframes ms-spin{to{transform:rotate(360deg)}}',

      '.ms-tip{pointer-events:none;white-space:normal;overflow-wrap:anywhere;max-height:44vh;overflow:hidden;position:absolute;left:0;top:0;pointer-events:none;max-width:300px;padding:9px 11px;border-radius:10px;',
      'background:rgba(8,13,26,0.9);border:1px solid rgba(120,140,190,0.26);box-shadow:0 14px 34px rgba(0,0,0,.5);',
      'transform:translate(-9999px,-9999px)}',
      '.ms-tip-dust{opacity:.75}',
      '.ms-tip-title{font-size:12.5px;color:#eef3ff;font-weight:600;margin-bottom:5px;line-height:1.5}',
      '.ms-tip-meta{font-size:11px;color:#8d9aba;margin-bottom:6px}',
      '.ms-tip-text{font-size:11.5px;color:#a9b6d4;line-height:1.65}',

      '.ms-card{position:absolute;right:22px;top:22px;width:328px;max-height:calc(100% - 120px);overflow:auto;',
      'background:rgba(9,14,27,0.94);border:1px solid rgba(120,140,190,0.26);border-radius:14px;padding:16px 16px 14px;',
      'box-shadow:0 22px 60px rgba(0,0,0,.55)}',
      '.ms-card-close{position:absolute;right:10px;top:8px;border:0;background:transparent;color:#7d88a6;',
      'font-size:18px;cursor:pointer;line-height:1}',
      '.ms-card-kind{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:9px}',
      '.ms-pill{font-size:10.5px;letter-spacing:1px;padding:2px 8px;border-radius:20px;border:1px solid;color:#b9cdf0}',
      '.ms-pill-dim{border-color:rgba(140,160,200,0.35);color:#96a2c0}',
      '.ms-pill-dust{border-color:rgba(139,147,184,0.5);color:#a9b2cc}',
      '.ms-card-title{margin:0 0 11px;font-size:14.5px;line-height:1.55;color:#f0f5ff;font-weight:600}',
      '.ms-meter{position:relative;height:5px;border-radius:3px;background:rgba(90,110,160,0.24);margin-bottom:13px}',
      '.ms-meter-fill{position:absolute;left:0;top:0;bottom:0;border-radius:3px;',
      'background:linear-gradient(90deg,#7bf0d0,#ffd479)}',
      '.ms-meter span{position:absolute;right:0;top:-17px;font-size:10.5px;color:#8d9aba}',
      '.ms-facts{display:grid;grid-template-columns:1fr 1fr;gap:8px 10px;margin:0 0 13px}',
      '.ms-fact{margin:0}',
      '.ms-fact dt{font-size:10.5px;color:#7b87a6;letter-spacing:.5px}',
      '.ms-fact dd{margin:2px 0 0;font-size:12px;color:#d4dffa}',
      '.ms-card-text{font-size:12px;line-height:1.75;color:#b3c0dd;white-space:pre-wrap;max-height:220px;overflow:auto;',
      'padding:10px 11px;border-radius:9px;background:rgba(20,28,48,0.55);border:1px solid rgba(110,130,180,0.16)}',
      '.ms-usage{margin-top:13px}',
      '.ms-usage-title{font-size:10.5px;color:#7b87a6;letter-spacing:1px;margin-bottom:7px}',
      '.ms-usage-row{display:flex;justify-content:space-between;font-size:11px;color:#93a0be;padding:3px 0;',
      'border-bottom:1px dashed rgba(110,130,180,0.14)}',
      '.ms-usage-row em{font-style:normal;color:#7bf0d0;font-size:10.5px;opacity:.8}',
      '.ms-card-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px}',

      '.ms-impression{margin:-4px 0 12px;padding:9px 11px;border-radius:10px;background:rgba(255,159,122,0.09);',
      'border:1px solid rgba(255,159,122,0.22);font-size:12px;line-height:1.7;color:#ffcdb8}',
      '.ms-rel{margin-top:16px;border-top:1px solid rgba(120,140,190,0.16);padding-top:12px}',
      '.ms-sess{margin-top:14px;padding-top:12px;border-top:1px solid rgba(120,140,190,0.14)}',
      '.ms-sess-list{display:flex;flex-direction:column;gap:4px;max-height:168px;overflow:auto}',
      '.ms-sess-item{display:flex;gap:8px;align-items:baseline;text-align:left;cursor:pointer;border:none;',
      'background:rgba(120,150,220,0.06);border-radius:6px;padding:5px 8px;color:#c7d4ea;font-size:11.5px}',
      '.ms-sess-item:hover{background:rgba(120,150,220,0.16);color:#eef4ff}',
      '.ms-sess-at{color:#7d88a6;flex:0 0 auto;font-variant-numeric:tabular-nums}',
      '.ms-sess-t{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.ms-rel-title{font-size:11px;letter-spacing:2px;color:#7d88a6;margin-bottom:8px}',
      '.ms-rel-title em{margin-left:6px;font-style:normal;color:#98a6c6}',
      '.ms-rel-row{display:flex;align-items:center;gap:8px;font-size:12px;color:#cfdbf4;padding:3px 0}',
      '.ms-rel-kind{font-size:10.5px;letter-spacing:.5px;flex:0 0 auto}',
      '.ms-rel-name{flex:1 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.ms-rel-x{appearance:none;border:0;background:transparent;color:#6f7a99;cursor:pointer;font-size:14px;line-height:1;flex:0 0 auto;padding:0;width:16px;height:16px;display:grid;place-items:center}',
      '.ms-rel-empty{font-size:11.5px;color:#6f7a99;margin-bottom:8px}',
      '.ms-core{width:352px}',
      '.ms-modal-mask.ms-mask-dock{display:contents}',
      '.ms-dock{position:absolute;right:16px;top:10px;width:286px;display:flex;flex-direction:column;gap:8px;z-index:9;pointer-events:none}',
      '.ms-dock > *{pointer-events:auto}',
      '.ms-radar-card.ms-radar-dock{width:100%;max-height:calc(100% - 250px);overflow:hidden;pointer-events:auto;box-shadow:0 18px 40px rgba(0,0,0,.55);position:relative;left:auto;top:auto;transform:none;margin:0;padding:12px 12px 8px}',
      '.ms-ctx-card{display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:14px;pointer-events:auto;',
      'background:linear-gradient(180deg,rgba(12,22,38,0.97),rgba(8,14,26,0.98));border:1px solid rgba(120,170,200,0.26);',
      'box-shadow:0 14px 32px rgba(0,0,0,.5)}',
      '.ms-ctx-label{font-size:12px;letter-spacing:2px;color:#9fb4d8}',
      '.ms-ctx-sub{margin-left:auto;font-size:11px;color:#7f92b2;letter-spacing:.5px}',
      '.ms-radar-dock .ms-radar-head{flex-wrap:wrap;gap:6px}',
      '.ms-radar-dock .ms-radar-title{font-size:13px}',
      '.ms-radar-dock .ms-radar-svg{width:240px;height:240px;margin:0 auto}',
      '.ms-radar-dock .ms-radar-body{gap:0}',
      '.ms-radar-dock .ms-radar-history{margin-top:2px}',
      '.ms-radar-dock .ms-spark svg{width:246px;height:52px}',
      '.ms-radar-dock .ms-slider-row{padding-top:4px}',
      '.ms-radar-dock .ms-radar-body{flex-direction:column}',
      '.ms-radar-dock .ms-radar-chart{transform:scale(.78);transform-origin:center}',
      '.ms-radar-dock .ms-spark-wrap,.ms-radar-dock .ms-slider-wrap{display:none}',
      '.ms-ctx{display:inline-flex;align-items:center;gap:4px;margin-left:auto;margin-right:6px}',
      '.ms-ctx em{font-style:normal;font-size:11px;color:#9fb4d8}',
      '.ms-order-flip{position:absolute;right:46px;top:14px;font:inherit;font-size:12px;padding:3px 9px;border-radius:999px;border:1px solid rgba(160,200,240,.28);background:rgba(20,28,44,.8);color:#cfe2ff;cursor:pointer}',
      '.ms-order-flip:hover{border-color:rgba(190,220,255,.6);color:#fff}',
      '.ms-core-sub{font-size:11.5px;line-height:1.7;color:#8d9aba;margin:0 0 10px}',
      '.ms-tabs{display:flex;gap:6px;margin-bottom:10px}',
      '.ms-tab{appearance:none;flex:1 1 0;display:flex;align-items:center;justify-content:center;gap:5px;',
      'background:rgba(18,26,46,0.72);border:1px solid rgba(120,140,190,0.22);border-radius:8px;',
      'color:#aebbd6;font-size:12px;padding:6px 4px;cursor:pointer;font-family:inherit}',
      '.ms-tab em{font-style:normal;font-size:10.5px;color:#6f7a99}',
      '.ms-tab-on{background:rgba(255,212,121,0.14);border-color:rgba(255,212,121,0.45);color:#ffe6b0}',
      '.ms-tab-on em{color:#ffd479}',
      '.ms-core-list{display:flex;flex-direction:column;gap:5px;margin-bottom:10px;max-height:46vh;overflow:auto}',
      '.ms-core-item{appearance:none;display:flex;flex-direction:column;gap:2px;text-align:left;width:100%;',
      'background:rgba(14,21,38,0.66);border:1px solid rgba(120,140,190,0.16);border-radius:8px;',
      'padding:7px 9px;cursor:pointer;font-family:inherit;color:#dbe6ff}',
      '.ms-core-item:hover{background:rgba(28,40,68,0.8);border-color:rgba(140,170,230,0.4)}',
      '.ms-core-name{font-size:12px;color:#e8f0ff;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.ms-core-preview{font-size:10.5px;line-height:1.5;color:#8d9aba;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.ms-core-date{font-size:9.5px;color:#5d6885;letter-spacing:.4px}',
      '.ms-rel-form{display:flex;flex-direction:column;gap:7px;margin-top:9px}',
      '.ms-field{display:flex;flex-direction:column;gap:6px;margin-bottom:11px}',
      '.ms-field>span{font-size:11px;letter-spacing:1px;color:#8d9aba}',
      '.ms-input{appearance:none;width:100%;box-sizing:border-box;background:rgba(8,13,26,0.9);color:#e6eeff;',
      'border:1px solid rgba(120,140,190,0.26);border-radius:8px;padding:7px 9px;font-size:12px;',
      'font-family:inherit;line-height:1.6}',
      '.ms-input:focus{outline:none;border-color:rgba(123,240,208,0.5)}',
      '.ms-textarea{resize:vertical;min-height:64px}',
      '.ms-select{cursor:pointer}',
      '.ms-range{width:100%;accent-color:#ffd479}',
      '.ms-modal-mask{position:absolute;inset:0;background:rgba(3,6,14,0.66);display:flex;align-items:center;justify-content:center;z-index:70}',
      '.ms-modal{width:360px;max-width:calc(100% - 60px);background:rgba(9,14,27,0.97);border:1px solid rgba(120,140,190,0.28);',
      'border-radius:14px;padding:18px;box-shadow:0 24px 70px rgba(0,0,0,.6)}',
      '.ms-modal h3{margin:0 0 14px;font-size:14px;font-weight:600;color:#f0f5ff;letter-spacing:1px}',

      '.ms-future{position:absolute;right:24px;bottom:26px;font-size:11px;letter-spacing:1px;',
      'color:#ffcf9a;background:rgba(255,159,122,0.12);border:1px solid rgba(255,159,122,0.3);',
      'padding:5px 11px;border-radius:20px}',
    ].join('\n')

    var ATLAS_CSS = `
.ms-atlas{
  --paper:#e8ece9;--paper-plate:#f3f5ef;--ink:#202d36;--muted:#485963;
  --blue:#284cab;--blue-deep:#203b85;--blue-soft:#b4bfd9;--rule:#a7b2bd;
  --mono:"Cascadia Mono",Consolas,monospace;
  --sans:"PingFang SC","Microsoft YaHei",system-ui,sans-serif;
  --serif:"Noto Serif SC",SimSun,Georgia,serif;
  --s:12px;--m:14px;--l:18px;--xl:56px;
  color:var(--ink);font:var(--m)/1.55 var(--sans);container-type:inline-size;
  display:grid;grid-template-rows:auto minmax(0,1fr) 58px;min-height:0;
  background:var(--paper);
}
.ms-atlas *{box-sizing:border-box}
.ms-atlas [hidden]{display:none!important}
.ms-atlas button{font:inherit;color:var(--ink);border:1px solid var(--rule);background:var(--paper-plate);cursor:pointer;min-height:44px;padding:0 14px;border-radius:0}
.ms-atlas button:hover,.ms-atlas button[aria-pressed="true"]{background:var(--blue-deep);color:var(--paper-plate);border-color:var(--blue-deep)}
.ms-atlas :focus-visible{outline:2px solid var(--blue);outline-offset:3px}
.ms-atlas .field-head,.ms-atlas .field-foot{display:flex;align-items:center;justify-content:space-between;gap:16px;position:relative;z-index:2;background:var(--paper-plate);min-width:0}
.ms-atlas .field-head{border-bottom:1px solid var(--rule);padding:0 24px;min-height:64px;flex-wrap:wrap;row-gap:4px}
.ms-atlas .field-foot{border-top:1px solid var(--rule);padding:0 24px}
.ms-atlas .identity{display:flex;gap:12px;align-items:center;line-height:1.2;flex:none}
.ms-atlas .identity strong{display:block;letter-spacing:.08em;font-size:var(--l);font-weight:600}
.ms-atlas .identity small,.ms-atlas .tag,.ms-atlas .sheet-id,.ms-atlas .specimen{font:var(--s)/1.35 var(--mono);letter-spacing:.075em;color:var(--muted)}
.ms-atlas .identity svg{width:36px;height:36px;fill:none;stroke:var(--blue);stroke-width:1.35}
.ms-atlas .head-tools{display:flex;align-items:center;gap:8px;white-space:nowrap;flex:none}
.ms-atlas .specimen{margin-right:8px}
.ms-atlas .m-nav{display:flex;align-items:center;gap:4px}
.ms-atlas .m-nav-link{border:1px solid transparent;background:transparent;color:var(--blue-deep);min-height:44px;min-width:52px;padding:0 12px;display:grid;place-items:center;font-size:var(--m);white-space:nowrap;border-radius:0}
/* 确认稿里『构造线 / 复位』是实心细框按钮（not 透明导航格）：底色 paper-plate、边 rule、字 ink、左右 14px */
.ms-atlas .m-tool-btn,.ms-atlas .m-icon-btn{border:1px solid var(--rule);background:var(--paper-plate);color:var(--ink);min-height:44px;min-width:0;padding:0 14px;display:grid;place-items:center;font-size:var(--m);white-space:nowrap;border-radius:0}
.ms-atlas .m-nav-link:hover{background:color-mix(in srgb,var(--blue) 8%,var(--paper-plate));color:var(--blue-deep);border-color:var(--rule)}
/* 确认稿按钮的悬停是实心钴蓝反转（.field button:hover），不是浅底 */
.ms-atlas .m-tool-btn:hover,.ms-atlas .m-icon-btn:hover{background:var(--blue-deep);color:var(--paper-plate);border-color:var(--blue-deep)}
.ms-atlas .m-nav-link.is-on{background:var(--blue-deep);border-color:var(--blue-deep);color:var(--paper-plate);font-weight:600}
.ms-atlas .m-nav-link.is-on:hover{color:var(--paper-plate)}
.ms-atlas .scope-nav{margin-right:auto;padding-left:16px;border-left:1px solid var(--rule);flex:none}
.ms-atlas .view-nav{margin-left:8px}
/* 确认稿里只有『归属』那一格是实心，『图谱/情绪』当前项是浅底细框 */
.ms-atlas .view-nav .m-nav-link.is-on{background:color-mix(in srgb,var(--blue) 8%,var(--paper-plate));border-color:var(--rule);color:var(--blue-deep);font-weight:400}
.ms-atlas .view-nav .m-nav-link.is-on:hover{background:color-mix(in srgb,var(--blue) 8%,var(--paper-plate));color:var(--blue-deep)}
.ms-atlas .m-tool-btn[aria-pressed="true"]{background:var(--blue-deep);border-color:var(--blue-deep);color:var(--paper-plate)}
.ms-atlas .m-icon-btn{width:auto;min-width:0}
.ms-atlas .m-full-btn{width:44px;min-width:44px;padding:0}
.ms-atlas .m-icon-btn svg{width:19px;height:19px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
.ms-atlas .m-more{position:relative;flex:none}
.ms-atlas .m-more summary{list-style:none;border:1px solid var(--rule);background:var(--paper-plate);color:var(--blue-deep);min-height:44px;padding:0 12px;display:grid;place-items:center;cursor:pointer;font-size:var(--m);white-space:nowrap}
.ms-atlas .m-more summary::-webkit-details-marker{display:none}
.ms-atlas .m-more>div{position:absolute;right:0;bottom:calc(100% + 8px);width:232px;max-width:calc(100vw - 24px);display:grid;gap:6px;background:var(--paper-plate);border:1px solid var(--rule);padding:8px;z-index:20;box-sizing:border-box;container-type:inline-size;overflow-x:clip}
/* 浮层里每一样都不能顶出框：按钮和日期档都按可用宽度缩，宁可行数多一行 */
.ms-atlas .m-more>div>*{min-width:0;max-width:100%;box-sizing:border-box}
.ms-atlas .m-more>div .timetravel{width:100%}
.ms-atlas .m-more:not([open])>div{display:none}
.ms-atlas .m-more>div button{min-height:34px;padding:0 10px;text-align:left;justify-content:flex-start;display:flex;align-items:center}
.ms-atlas .plate{position:relative;overflow:hidden;isolation:isolate;background:var(--paper);min-height:0}
.ms-atlas .grid-paper{position:absolute;inset:12px;pointer-events:none;border:1px solid color-mix(in srgb,var(--rule) 70%,transparent);background-image:linear-gradient(90deg,transparent 95%,color-mix(in srgb,var(--blue) 5%,transparent) 95%),linear-gradient(transparent 95%,color-mix(in srgb,var(--blue) 5%,transparent) 95%);background-size:24px 24px}
.ms-atlas .ms-canvas{position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;cursor:crosshair}
.ms-atlas .plate:active .ms-canvas{cursor:grabbing}
.ms-atlas .caption{position:absolute;left:40px;top:40px;pointer-events:none;padding:0 20px 10px 0;background:linear-gradient(100deg,var(--paper) 66%,transparent)}
.ms-atlas .tag{color:var(--blue-deep);display:flex;align-items:center;gap:8px}
.ms-atlas .tag b{width:26px;height:2px;background:var(--blue);display:inline-block}
.ms-atlas .caption h1{font:600 var(--xl)/1.12 var(--serif);letter-spacing:.035em;margin:12px 0 8px;color:var(--ink)}
.ms-atlas .caption p{margin:0;color:var(--muted);font-size:var(--m)}
.ms-atlas .sheet-id{position:absolute;right:38px;top:42px;padding:6px 0 6px 12px;border-top:2px solid var(--ink);pointer-events:none;background:var(--paper);white-space:nowrap}
.ms-atlas .sheet-id i{display:inline-block;width:8px;height:8px;background:var(--blue);margin-right:6px}
.ms-atlas .sheet-id span{margin:0 3px}
.ms-atlas .readout{position:absolute;bottom:34px;left:40px;display:flex;align-items:baseline;gap:8px;background:var(--paper-plate);border-top:2px solid var(--ink);padding:8px 12px;color:var(--muted);font-size:var(--s);pointer-events:none;white-space:nowrap}
.ms-atlas .readout strong{color:var(--blue-deep);font:600 var(--l)/1 var(--mono)}
.ms-atlas .readout i{height:16px;align-self:center;border-left:1px solid var(--rule);margin:0 4px;display:inline-block}
.ms-atlas .scale{position:absolute;right:38px;bottom:34px;display:flex;align-items:center;border:1px solid var(--rule);background:var(--paper-plate);z-index:3}
.ms-atlas .scale button{width:44px;min-height:40px;padding:0;border:0;font-size:var(--l);background:transparent}
.ms-atlas .scale button:hover{background:var(--blue-deep);color:var(--paper-plate)}
.ms-atlas .scale output{min-width:58px;text-align:center;color:var(--muted);font:var(--s)/1 var(--mono)}
.ms-atlas .plate-empty{position:absolute;left:40px;bottom:76px;font:var(--s)/1.4 var(--mono);color:var(--muted);pointer-events:none}
.ms-atlas .kinds{display:flex;align-items:center;gap:10px;color:var(--muted);font-size:var(--s);min-width:0;flex:0 1 auto;overflow-x:auto;overflow-y:visible;scrollbar-width:none}
.ms-atlas .kinds::-webkit-scrollbar{display:none}
.ms-atlas .m-kind{display:flex;align-items:center;gap:6px;border:1px solid transparent;background:transparent;min-height:32px;padding:0 6px;font-size:var(--s);color:var(--muted);white-space:nowrap;flex:none}
.ms-atlas .m-kind:hover{background:color-mix(in srgb,var(--blue) 8%,var(--paper-plate));color:var(--blue-deep);border-color:var(--rule)}
/* 确认稿底栏的类别只是标记，不占实心块；选中态用细框浅底，和顶栏『图谱/情绪』一致 */
.ms-atlas .m-kind.is-on{background:color-mix(in srgb,var(--blue) 8%,var(--paper-plate));border-color:var(--rule);color:var(--blue-deep);font-weight:600}
.ms-atlas .m-kind.is-on:hover{background:color-mix(in srgb,var(--blue) 8%,var(--paper-plate));color:var(--blue-deep)}
.ms-atlas .m-kind b{font:600 var(--s)/1 var(--mono)}
.ms-atlas .m-kind-dot{width:8px;height:8px;border:1px solid var(--blue);display:inline-block}
.ms-atlas .m-kind-all{border-radius:50%;background:var(--blue)}
.ms-atlas .m-kind-episode{border-radius:50%;background:var(--blue)}
.ms-atlas .m-kind-document{border-radius:50%}
.ms-atlas .m-kind-person{transform:rotate(45deg)}
.ms-atlas .m-kind-promise{transform:rotate(45deg);background:var(--blue)}
.ms-atlas .m-kind.is-on .m-kind-dot{border-color:var(--blue)}
.ms-atlas .timetravel{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;min-width:0}
.ms-atlas .timetravel .m-chip{min-width:0;padding:0 6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* 面板被挤窄（窄面板/窄窗）时收起第二列，日期按钮单列排，宁可多滚一行也不许顶出框外 */
@container (max-width:200px){.ms-atlas .timetravel{grid-template-columns:minmax(0,1fr)}}
.ms-atlas .tt-label{font-weight:600;white-space:nowrap;margin-right:10px;color:var(--ink);font-size:var(--s)}
.ms-atlas .m-chip{border:1px solid var(--rule);border-radius:0;background:var(--paper-plate);color:var(--ink);min-height:34px;padding:0 10px;white-space:nowrap;font-size:var(--s)}
.ms-atlas .m-chip.is-on{background:var(--blue-deep);border-color:var(--blue-deep);color:var(--paper-plate);font-weight:600}
.ms-atlas .foot-tools{display:flex;align-items:center;gap:8px;flex:none}
/* 日结 / 知识群岛 / 旧日档案：底栏直排按钮组，和「固定点档案」一样看得见，不用先展开下拉 */
.ms-atlas .foot-sheets{display:flex;align-items:center;gap:0;flex:none;border-left:1px solid var(--rule)}
.ms-atlas .foot-sheets .m-sheet-btn{border:0;border-right:1px solid var(--rule);background:transparent;color:var(--blue-deep);min-height:44px;padding:0 14px;white-space:nowrap;font-size:var(--m);border-radius:0}
.ms-atlas .foot-sheets .m-sheet-btn:hover{background:var(--blue-deep);color:var(--paper-plate)}
.ms-atlas .foot-sheets .m-sheet-btn[aria-pressed="true"]{background:var(--blue-deep);color:var(--paper-plate);border-color:var(--blue-deep)}
.ms-atlas .hint{font-size:var(--s);color:var(--muted);white-space:nowrap;flex:0 1 auto;overflow:hidden;text-overflow:ellipsis}
.ms-atlas .hint b{color:var(--blue);margin:0 4px;font-weight:400}
.ms-atlas .m-demo{border:0;border-left:1px solid var(--rule);background:transparent;color:var(--blue-deep);min-height:44px;padding:0 12px 0 16px;white-space:nowrap;font-size:var(--m)}
.ms-atlas .m-demo:hover{background:var(--blue-deep);color:var(--paper-plate)}
.ms-atlas .m-more-label{font:var(--s)/1 var(--mono);letter-spacing:.08em;color:var(--muted);padding:2px 2px 0}
.ms-atlas .foot-hint,.ms-atlas .foot-note{font-size:var(--s);color:var(--muted);white-space:nowrap}
.ms-atlas .foot-hint b{color:var(--blue);margin:0 4px}
.ms-atlas .m-latest{margin-left:auto;white-space:nowrap}
.ms-atlas .m-latest:disabled{color:color-mix(in srgb,var(--muted) 55%,transparent);cursor:default}
.ms-atlas .m-latest:disabled:hover{background:var(--paper-plate);color:color-mix(in srgb,var(--muted) 55%,transparent);border-color:var(--rule)}
.ms-atlas .record{position:absolute;top:150px;right:38px;width:min(294px,calc(100% - 76px));bottom:150px;max-height:none;overflow:auto;background:var(--paper-plate);border:1px solid var(--rule);border-top:3px solid var(--blue);z-index:4;padding:0;min-height:0;box-shadow:none;border-radius:0;color:var(--ink)}
.ms-atlas .record header{display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid var(--rule);padding-left:16px;font:var(--s)/1 var(--mono);color:var(--blue-deep)}
.ms-atlas .ms-card-close{border:0;border-left:1px solid var(--rule);width:40px;min-height:36px;padding:0;font-size:var(--l);background:transparent;color:var(--blue-deep);border-radius:0}
.ms-atlas .record-body{padding:16px}
.ms-atlas .record-kicker{margin:0 0 8px;color:var(--muted);font-size:var(--s)}
.ms-atlas .record h2{font:600 24px/1.24 var(--serif);margin:0 0 12px;color:var(--ink)}
.ms-atlas .record-text{margin:0 0 14px;line-height:1.75;font-size:13px;max-height:224px;overflow:auto}
.ms-atlas .ms-record .ms-record-head{display:flex;align-items:center;justify-content:space-between;margin:-14px -14px 0;border-bottom:1px solid var(--rule);padding-left:14px;font:var(--s)/1 var(--mono);color:var(--blue-deep);letter-spacing:.06em;min-height:36px}
.ms-atlas .ms-record .ms-record-id{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ms-atlas .ms-record .ms-record-head .ms-card-close{position:static;border-top:0;border-right:0;border-left:1px solid var(--rule);width:44px;min-height:36px;flex:none}
.ms-atlas .ms-record .ms-card-kind{margin:0 -14px 12px;padding:8px 40px 8px 14px;background:color-mix(in srgb,var(--blue) 8%,var(--paper-plate));border-bottom:1px solid var(--rule)}
.ms-atlas .ms-pill{font-size:var(--s);color:var(--blue-deep)!important;border-color:var(--rule)!important;border-radius:0;letter-spacing:.04em}
.ms-atlas .ms-fact dt,.ms-atlas .ms-meter span,.ms-atlas .ms-rel-title,.ms-atlas .ms-core-date,.ms-atlas .ms-usage-title,.ms-atlas .ms-sess-at,.ms-atlas .ms-rel-empty,.ms-atlas .ms-core-sub,.ms-atlas .ms-field>span,.ms-atlas .ms-promise-meta{font-size:var(--s)}
.ms-atlas .ms-rel-title{letter-spacing:.14em}
.ms-atlas .ms-day-chips{display:flex;flex-wrap:wrap;gap:4px;margin:8px 0 10px}
.ms-atlas .ms-day-chips .m-chip{min-height:26px;padding:0 7px;font-size:11px;letter-spacing:0}
.ms-atlas .ms-day-text{font-size:12px;line-height:1.65;color:var(--ink)}
.ms-atlas .ms-day-text h3{margin:12px 0 4px;font-family:var(--serif);font-size:12px;letter-spacing:1px;color:var(--blue-deep);border-bottom:1px solid var(--rule);padding-bottom:3px}
.ms-atlas .ms-day-text h3.ms-day-head{margin-top:0;font-size:13px;border-bottom:2px solid var(--blue)}
.ms-atlas .ms-day-item{margin:0 0 4px;padding-left:9px;position:relative}
.ms-atlas .ms-day-item:before{content:'';position:absolute;left:0;top:8px;width:3px;height:3px;background:var(--blue)}
.ms-atlas .ms-day-foot{margin:10px 0 0;font-size:11px;color:var(--muted)}
.ms-atlas .ms-day-note{margin:8px 0;font-size:12px;color:var(--muted)}
/* 事件检索 / 日结：和知识群岛同一块板面，四段结构（头 / 控件 / 正文 / 脚注）。
   起笔期间卡片本来就是「没上色」的：边框、背景、正文全透明，只有墨线在长，
   哪一组描到了哪一组才浮出来，所以不会闪。参数（时间线、线宽、笔尖）照预览稿。 */
.ms-atlas .ms-card.ms-event-sheet{width:min(920px,calc(100% - 32px));right:16px;top:72px;bottom:72px;box-sizing:border-box;padding:0;display:grid;grid-template-rows:auto auto minmax(0,1fr) auto;overflow:hidden;container-type:inline-size;opacity:1}
.ms-atlas .ms-event-head-bar{position:relative;padding:16px 20px 10px}
.ms-atlas .ms-event-head-bar .ms-kicker{margin:0 0 4px}
.ms-atlas .ms-event-head-bar .ms-card-title{margin:0;padding-right:48px;font:600 24px/1.25 var(--serif)}
.ms-atlas .ms-event-controls{display:grid;gap:9px;padding:10px 20px 12px;border-bottom:1px solid color-mix(in srgb,var(--rule) 60%,transparent)}
.ms-atlas .ms-event-body{min-height:0;overflow:auto;padding:12px 20px;scrollbar-width:thin}
.ms-atlas .ms-event-foot{margin:0;padding:9px 20px 12px;border-top:1px solid color-mix(in srgb,var(--rule) 60%,transparent);font:11.5px/1.6 var(--mono);letter-spacing:.02em;color:var(--muted)}
.ms-atlas .ms-event-tabs{display:flex;gap:2px;border-bottom:1px solid var(--rule)}
.ms-atlas .ms-event-tabs button{flex:0 0 auto;min-width:104px;min-height:34px;padding:0 12px;border:0;border-bottom:2px solid transparent;background:none;color:var(--muted);font:12px/1 var(--mono);letter-spacing:.06em;cursor:pointer;border-radius:0}
.ms-atlas .ms-event-tabs button.is-on{color:var(--blue-deep);border-bottom-color:var(--blue);font-weight:600}
.ms-atlas .ms-event-tabs button:hover{color:var(--blue-deep)}
.ms-atlas .ms-event-chips{display:flex;flex-wrap:wrap;align-items:center;gap:4px;margin:0}
.ms-atlas .ms-event-chips .m-chip{min-height:30px;padding:0 9px;font-size:11.5px}
.ms-atlas .ms-event-search{display:flex;gap:4px;max-width:560px}
.ms-atlas .ms-event-field{flex:1 1 auto;min-width:0;display:flex}
.ms-atlas .ms-event-search input{flex:1 1 auto;min-width:0;min-height:34px;box-sizing:border-box;border:1px solid var(--rule);background:var(--paper);color:var(--ink);padding:5px 9px;font-size:13px;border-radius:0}
.ms-atlas .ms-event-search button{min-height:34px;padding:0 14px;border:1px solid var(--rule);background:var(--paper);color:var(--blue-deep);font-size:13px;border-radius:0;cursor:pointer}
.ms-atlas .ms-event-search input:focus-visible,.ms-atlas .ms-event-search button:focus-visible,.ms-atlas .ms-event-tabs button:focus-visible{outline:2px solid var(--blue);outline-offset:1px}
.ms-atlas .ms-event-list{list-style:none;margin:0;padding:0}
.ms-atlas .ms-event-row{border-bottom:1px solid color-mix(in srgb,var(--rule) 55%,transparent)}
.ms-atlas .ms-event-row.is-open{border-bottom-color:var(--blue)}
.ms-atlas .ms-event-head{display:grid;grid-template-columns:52px minmax(0,1fr) 20px;align-items:baseline;gap:8px;width:100%;min-height:36px;padding:5px 0;border:0;background:none;color:inherit;text-align:left;cursor:pointer;border-radius:0}
.ms-atlas .ms-event-head:hover .ms-event-title{text-decoration:underline;text-underline-offset:.2em}
.ms-atlas .ms-event-head:focus-visible{outline:2px solid var(--blue);outline-offset:-2px}
.ms-atlas .ms-event-time{font:12px/1.4 var(--mono);color:var(--muted);letter-spacing:.02em}
.ms-atlas .ms-event-title{font-size:13.5px;line-height:1.5;color:var(--ink);overflow-wrap:anywhere}
.ms-atlas .ms-event-mark{font:13px/1 var(--mono);color:var(--blue-deep);text-align:right}
.ms-atlas .ms-event-gist{margin:0 0 6px;padding-left:60px;font-size:12.5px;line-height:1.55;color:var(--muted);overflow-wrap:anywhere}
.ms-atlas .ms-event-detail{margin:0 0 8px;padding:8px 11px;border-left:2px solid var(--blue);background:color-mix(in srgb,var(--blue) 5%,var(--paper-plate));font-size:12.5px;line-height:1.65;display:grid;gap:3px;overflow-wrap:anywhere}
.ms-atlas .ms-event-tag{font:10.5px/1.4 var(--mono);letter-spacing:.06em;color:var(--blue-deep)}
.ms-atlas .ms-event-note{color:var(--muted)}
/* 宽面板：条目走两栏，展开的那条占满一行，一屏能看完整一天 */
@container (min-width:680px){
  .ms-atlas .ms-event-list{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);column-gap:34px;align-content:start}
  .ms-atlas .ms-event-row.is-open{grid-column:1 / -1}
  .ms-atlas .ms-event-title{font-size:14px}
  .ms-atlas .ms-event-gist{font-size:13px}
}
/* 墨线层：只在起笔那不到一秒里存在，画完拆掉。
     它挂在 body 上、用 fixed 定位（唯一能和 getBoundingClientRect 对齐的坐标系），
     所以在 .ms-atlas 外面，颜色不能用 --blue 这些变量，直接写死同一套色值。 */
  .ms-sheet-ink{position:fixed;z-index:10090;pointer-events:none;overflow:hidden}
  .ms-sheet-ink path{fill:none;stroke-linejoin:round}
  .ms-sheet-ink .ms-ink-line{stroke-dasharray:1 1;stroke-dashoffset:1;stroke-linecap:round;fill:none}
  /* 窗口用的细实线：可见径不做 dash，长度完全由遮罩里那条白径推进决定，所以从头到尾都是实线 */
  .ms-sheet-ink .ms-ink-solid{fill:none;stroke-linecap:round}
  /* 实线的抽线靠自己的 dash：pathLength=1，一整段实线 + 一整段空，动画 dashoffset 1→0。
     原来这里是一条白径藏在遮罩里推进，DOM 要翻倍；现在可见径自己就能「长出来」，
     线宽、缓动、时长、笔尖位置都没变。 */
  .ms-sheet-ink .ms-ink-draw{stroke-dasharray:1 1;stroke-dashoffset:1}
  /* 遮罩里那条看不见的推进径：白＝透出，自己必须是虚线才能「一段段让出来」 */
  .ms-sheet-ink .ms-ink-reveal{fill:none;stroke:#fff;stroke-dasharray:1 1;stroke-dashoffset:1;stroke-linecap:butt}
  .ms-sheet-ink .ms-sheet-ink-line{stroke:#284cab;stroke-opacity:.76}
  .ms-sheet-ink .ms-sheet-ink-strong{stroke:#284cab;stroke-opacity:.98}
  .ms-sheet-ink .ms-sheet-ink-halo{fill:#b4bfd9;opacity:.58}
  .ms-sheet-ink .ms-sheet-ink-core{fill:#f3f5ef;stroke:#284cab;stroke-width:1.15}
  .ms-sheet-ink .ms-sheet-ink-pin{fill:#284cab}
  .ms-sheet-ink .ms-sheet-ink-head{opacity:0}
  @keyframes ms-sheet-settle{to{border-color:var(--rule);border-top-color:var(--blue)}}
  @keyframes ms-divider-settle{to{border-color:color-mix(in srgb,var(--rule) 60%,transparent)}}
  /* —— 起笔态：照预览稿 window-ink.js + atlas.css 的 window-settle ——
     1) 边框先透明，由墨线自己把框画出来，690ms 再落回真边框；
        不这么做的话真边框一直压在上面，墨线和它是同色，等于白画。
     2) 内容分组先隐形，等墨线走到那一组才淡进来（头 227｜控制条 272｜正文 300｜
        条目 285 起每 58ms｜脚注 390），这就是「从左上往右下依次出现」。
     底色始终不透明：预览稿底下是纯色纸，真机底下是整张图谱，一透就像图坏了。 */
  @media (prefers-reduced-motion:no-preference){
    .ms-atlas :is(.ms-card,.ms-core-card,.ms-modal).is-window-tracing{border-color:transparent;border-top-color:transparent;animation:ms-sheet-settle 245ms ease-out 690ms forwards}
    .ms-atlas .is-window-tracing [data-ink="controls"],
    .ms-atlas .is-window-tracing [data-ink="foot"]{border-color:transparent;animation:ms-divider-settle 245ms ease-out 690ms forwards}
    /* 只藏「这一趟真的会描到」的组：data-ink 三段 + 被 around() 认领的行。
       以前这里还一刀切藏了所有 .ms-event-row，视口外那些没被描到的行就一直隐形，
       等收笔才一起蹦出来——那一下就是「打开会闪烁」。 */
    .ms-atlas .is-window-tracing [data-ink],
    .ms-atlas .is-window-tracing .ms-ink-row{opacity:0}
    .ms-atlas .is-window-tracing .ms-event-row{border-bottom-color:transparent;animation:ms-divider-settle 245ms ease-out 690ms forwards}
    /* 小窗（展开的原话/残影/全文）在落笔前按住：它是展开瞬间才插进来的，
       赶不上父卡的 is-window-tracing，不按就会先实显一两帧再被淡入拽回 0。
       只有「这一趟真的在给它起笔」时才加这个类，所以不会把普通内容按没。 */
    .ms-atlas .ms-ink-hold{opacity:0}
  }
.ms-atlas .ms-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.ms-atlas .ms-card.ms-kb-sheet{width:min(920px,calc(100% - 32px));right:16px;top:72px;bottom:72px;box-sizing:border-box;container-type:inline-size}
.ms-atlas .ms-kb-layout{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);align-items:start;gap:24px}
.ms-atlas .ms-kb-layout[hidden]{display:none}
@container (max-width:620px){.ms-atlas .ms-kb-layout{grid-template-columns:minmax(0,1fr);gap:12px}}
@container (max-width:340px){.ms-atlas .ms-kb-pins{position:static;aspect-ratio:auto;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px;padding:4px}.ms-atlas .ms-kb-pins .ms-kb-pin{position:static;transform:none}}
.ms-atlas .ms-kb-pins{position:absolute;inset:0 0 auto;aspect-ratio:900/640;pointer-events:none}
.ms-atlas .ms-kb-pins button{pointer-events:auto}
.ms-atlas .ms-kb-meta{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;margin:6px 0}
.ms-atlas .ms-kb-meta input{width:5em}
.ms-atlas .ms-kb-sheet :is(input,textarea,select){box-sizing:border-box;background:var(--paper-plate);color:var(--ink);border:1px solid var(--rule);padding:6px;font:inherit}
.ms-atlas .ms-kb-sheet :is(button,input,textarea,select):focus-visible{outline:2px solid var(--blue-deep);outline-offset:2px}
.ms-atlas .ms-kb-sheet :is(button,select){min-height:36px}
.ms-atlas .ms-kb-sheet button:disabled{opacity:.62;cursor:not-allowed}
.ms-atlas .ms-kb-sheet .ms-btn[aria-pressed=true]{font-weight:600;text-decoration:underline;text-underline-offset:.2em}
.ms-atlas .ms-kb-item .ms-kb-badge,.ms-atlas .ms-kb-badge{display:inline-block;padding:2px 6px;border:1px solid var(--rule);color:var(--ink);font-size:11px}
.ms-atlas .ms-kb-badge.is-shared{border-color:var(--blue);color:var(--blue-deep);font-weight:600}
.ms-atlas .ms-kb-form{display:grid;gap:10px;margin-bottom:10px}
.ms-atlas .ms-kb-form label{display:grid;gap:4px}
.ms-atlas .ms-kb-form textarea{resize:vertical}
.ms-atlas .ms-kb-form button{justify-self:start}
.ms-atlas .ms-kb-plate{position:relative;border:1px solid var(--rule);background:var(--paper-plate);margin:6px 0 10px}
.ms-atlas .ms-kb-map{display:block;width:100%;height:auto}
.ms-atlas .ms-kb-pin{position:absolute;transform:translate(-50%,-50%);min-height:36px;padding:4px 6px;border:1px solid var(--blue);background:var(--paper-plate);color:var(--blue-deep);font:600 11px/1 var(--mono);white-space:nowrap;cursor:pointer}
.ms-atlas .ms-kb-pin:hover{background:var(--blue-soft);color:#fff}
.ms-atlas .ms-kb-pin.is-on{background:var(--blue-deep);border-color:var(--blue-deep);color:#fff}
.ms-atlas .ms-kb-footnote{margin:6px 0 0;font-size:11px;line-height:1.5;color:var(--muted)}
.ms-atlas .ms-kb-legend{display:flex;flex-wrap:wrap;gap:4px 12px;margin:6px 0 2px;font-size:11px;color:var(--muted)}
.ms-atlas .ms-kb-legend-item{display:inline-flex;align-items:baseline;gap:3px}
.ms-atlas .ms-kb-legend-item b{font:600 9.5px/1 var(--mono);color:var(--blue-deep);letter-spacing:.04em}
.ms-atlas .ms-kb-bar{display:flex;gap:4px;align-items:stretch}
.ms-atlas .ms-kb-search{flex:1 1 auto;min-width:0;display:block}
.ms-atlas .ms-kb-search input{width:100%;min-height:28px;padding:0 7px;font:inherit;font-size:12px;color:var(--ink);background:#fff;border:1px solid var(--rule);border-radius:0}
.ms-atlas .ms-kb-sum{display:flex;justify-content:space-between;align-items:center;gap:6px;margin:6px 0;font-size:11px;color:var(--muted)}
.ms-atlas .ms-kb-reset{min-height:22px;padding:0 6px;font-size:11px;border:1px solid transparent;background:none;color:var(--blue-deep);cursor:pointer}
.ms-atlas .ms-kb-reset:hover{border-color:var(--rule);background:var(--paper-plate)}
.ms-atlas .ms-kb-note{margin:6px 0;font-size:11px;line-height:1.5;color:var(--muted)}
.ms-atlas .ms-kb-list{border-top:1px solid var(--rule);padding-top:8px}
.ms-atlas .ms-kb-item{display:block;width:100%;text-align:left;padding:7px 4px;border:0;border-bottom:1px solid var(--rule);background:none;cursor:pointer;color:var(--ink)}
.ms-atlas .ms-kb-item:hover{background:color-mix(in srgb,var(--blue) 6%,transparent)}
.ms-atlas .ms-kb-item strong{display:block;font-size:12px;font-weight:600;color:var(--blue-deep);overflow-wrap:anywhere}
.ms-atlas .ms-kb-item span{display:block;margin-top:2px;font-size:10.5px;color:var(--muted)}
.ms-atlas .ms-kb-excerpt{display:block;margin-top:3px;font-style:normal;font-size:11px;line-height:1.5;color:var(--ink);overflow-wrap:anywhere}
.ms-atlas .ms-kb-doc{margin-top:10px;border-top:2px solid var(--blue);padding-top:8px}
.ms-atlas .ms-kb-doc-head{display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:12px;color:var(--blue-deep)}
.ms-atlas .ms-kb-pages{display:flex;flex-wrap:wrap;align-items:center;gap:3px;margin:8px 0 2px}
.ms-atlas .ms-kb-page{min-width:22px;min-height:22px;padding:0 5px;font:11px/1 var(--mono);letter-spacing:.02em;color:var(--blue-deep);background:#fff;border:1px solid var(--rule);border-radius:0;cursor:pointer}
.ms-atlas .ms-kb-page:hover:not(:disabled){border-color:var(--blue);background:var(--paper-plate)}
.ms-atlas .ms-kb-page:disabled{cursor:default;color:var(--muted);opacity:.55}
.ms-atlas .ms-kb-page.is-on{background:var(--blue-deep);border-color:var(--blue-deep);color:#fff;opacity:1}
.ms-atlas .ms-kb-gap{padding:0 1px;font:11px/1 var(--mono);color:var(--muted)}
.ms-atlas .ms-kb-doc-meta{margin:4px 0 6px;font-size:11px;color:var(--muted)}
.ms-atlas .ms-kb-doc-body{max-height:38vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px;line-height:1.7;color:var(--ink);border:1px solid var(--rule);background:#fff;padding:8px}
.ms-atlas .ms-card{position:absolute;top:150px;right:38px;width:min(294px,calc(100% - 76px));bottom:150px;max-height:none;overflow:auto;background:var(--paper-plate);border:1px solid var(--rule);border-top:3px solid var(--blue);border-radius:0;box-shadow:none;color:var(--ink);z-index:4;padding:14px;overflow-wrap:anywhere;scrollbar-width:thin}
.ms-atlas .ms-record{display:flex;flex-direction:column;overflow:hidden;padding:14px 14px 0}
.ms-atlas .ms-card-body{flex:1 1 auto;min-height:0;overflow:auto;overflow-wrap:anywhere;scrollbar-width:thin;padding-bottom:14px}
.ms-atlas .ms-record .ms-card-body .ms-card-text{max-height:none;overflow:visible}
.ms-atlas .ms-card-title{font:600 22px/1.3 var(--serif);margin:0 0 12px;color:var(--ink)}
.ms-atlas .ms-region-archive{display:flex;flex-direction:column;overflow:hidden}
.ms-atlas .ms-region-archive[hidden]{display:none}
.ms-atlas .ms-region-head{flex:none;border-bottom:1px solid var(--rule);padding-bottom:8px}
.ms-atlas .ms-region-head .ms-card-title{margin-bottom:4px;padding-right:36px}
.ms-atlas .ms-region-head .ms-card-close{width:44px;min-height:44px}
.ms-atlas .ms-region-meta{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0 8px;color:var(--muted);font-size:var(--s)}
.ms-atlas .ms-region-focus{min-height:44px;border:0;background:none;color:var(--blue-deep);padding:0 4px;font-size:var(--s);text-align:left;cursor:pointer}
.ms-atlas .ms-region-focus:hover{text-decoration:underline}
.ms-atlas .ms-region-items{min-height:0;overflow:auto;scrollbar-width:thin}
.ms-atlas .ms-region-items .ms-core-item{min-height:44px}
.ms-atlas .ms-region-archive :focus-visible{outline:2px solid var(--blue);outline-offset:-2px}
.ms-atlas .ms-region-empty{color:var(--muted);font-size:var(--m)}
.ms-atlas .record .ms-card-title,.ms-atlas .ms-record .ms-card-title{padding-right:34px}
.ms-atlas .ms-card .ms-card-close{position:absolute;right:0;top:0;border-top:0;border-right:0}
.ms-atlas .ms-card .ms-card-text{max-height:92px;overflow:auto}
.ms-atlas .ms-card-text{border-top:1px solid var(--rule);padding:10px 0 4px;font-size:13px;line-height:1.7;background:none;border-radius:0;color:var(--ink)}
.ms-atlas .ms-rel,.ms-atlas .ms-related{border-top:1px solid var(--rule);padding-top:10px;margin-top:12px;font-size:var(--s);color:var(--muted)}
.ms-atlas .ms-rel-title,.ms-atlas .ms-core-sub,.ms-atlas .ms-fact dt,.ms-atlas .ms-meter span,.ms-atlas .ms-sess-at,.ms-atlas .ms-usage-title,.ms-atlas .ms-field>span,.ms-atlas .ms-promise-meta,.ms-atlas .ms-rel-empty{color:var(--muted)}
.ms-atlas .ms-fact dd,.ms-atlas .ms-rel-row,.ms-atlas .ms-core-name,.ms-atlas .ms-promise-what{color:var(--ink)}
.ms-atlas .ms-rel-row button,.ms-atlas .ms-related button{display:block;width:100%;margin-top:6px;text-align:left;color:var(--blue-deep);min-height:32px;background:var(--paper);border:1px solid var(--rule);padding:0 8px}
.ms-atlas .ms-rel-row button:hover,.ms-atlas .ms-related button:hover{background:var(--blue-deep);color:var(--paper-plate);border-color:var(--blue-deep)}
.ms-atlas .ms-rel-x,.ms-atlas .ms-rel-kind{color:var(--blue-deep)!important}
.ms-atlas .ms-rel-row .ms-rel-open{width:auto;min-width:0;min-height:44px;margin:0;border:0;background:transparent;text-decoration:underline;text-underline-offset:3px;cursor:pointer}
.ms-atlas .ms-rel-row .ms-rel-open:hover{background:var(--blue-deep);color:var(--paper-plate)}
.ms-atlas .ms-rel-row .ms-rel-open:focus-visible{outline:2px solid var(--blue);outline-offset:-2px}
.ms-atlas .ms-rel-row .ms-rel-x{flex:0 0 32px;width:32px;margin:0;text-align:center;padding:0}
.ms-atlas :is(.ms-core-item,.ms-sess-item,.ms-input,.ms-impression){background:var(--paper);border:1px solid var(--rule);border-radius:0;color:var(--ink)}
.ms-atlas :is(.ms-core-item,.ms-sess-item):hover{background:color-mix(in srgb,var(--blue) 8%,var(--paper-plate));border-color:var(--blue);color:var(--ink)}
.ms-atlas .ms-meter{border-radius:0;margin-top:14px;background:color-mix(in srgb,var(--blue) 10%,var(--paper))}
.ms-atlas .ms-meter-fill{background:var(--blue);border-radius:0}
.ms-atlas .ms-range{accent-color:var(--blue)}
.ms-atlas .ms-dock{top:150px;right:38px;bottom:150px;max-height:none;overflow:auto}
.ms-atlas .ms-modal{background:var(--paper-plate);border:1px solid var(--rule);border-top:3px solid var(--blue);border-radius:0;color:var(--ink);box-shadow:none}
.ms-atlas .ms-modal h3{color:var(--ink);font-family:var(--serif)}
.ms-atlas .ms-btn,.ms-atlas .ms-mini,.ms-atlas .ms-tab,.ms-atlas .ms-order-flip{border-radius:0;border-color:var(--rule);background:var(--paper);color:var(--ink);letter-spacing:0;min-height:32px}
.ms-atlas .ms-btn:hover,.ms-atlas .ms-mini:hover,.ms-atlas .ms-tab:hover{background:color-mix(in srgb,var(--blue) 9%,var(--paper-plate));border-color:var(--blue);color:var(--blue-deep)}
.ms-atlas .ms-btn-primary,.ms-atlas .ms-tab-on,.ms-atlas .ms-btn-on{background:var(--blue-deep);border-color:var(--blue-deep);color:var(--paper-plate)}
.ms-atlas .ms-btn-primary:hover,.ms-atlas .ms-tab-on:hover{background:var(--blue);color:var(--paper-plate)}
.ms-atlas .ms-btn-danger{color:#8d2f3f;border-color:#c9a3a9}
.ms-atlas .ms-state{background:var(--paper);color:var(--muted);border:1px solid var(--rule);z-index:6;font-size:var(--s);padding:8px 12px;display:flex;align-items:center;gap:10px}
.ms-atlas .ms-state-error{color:#8d2f3f}
.ms-atlas .ms-state-note{color:var(--blue-deep)}
.ms-atlas .ms-state .ms-btn{min-height:28px}
.ms-atlas .ms-spinner{border-color:color-mix(in srgb,var(--rule) 70%,transparent);border-top-color:var(--blue)}
.ms-atlas .ms-toast{background:var(--paper-plate);border:1px solid var(--rule);border-left:3px solid var(--blue);color:var(--ink);border-radius:0;box-shadow:none;font-size:var(--s);z-index:7}
.ms-atlas .ms-toast-dot{background:var(--blue)}
.ms-atlas .ms-tip{color:var(--ink);background:var(--paper-plate);border:1px solid var(--rule);border-left:3px solid var(--blue);border-radius:0;box-shadow:none}
.ms-atlas .ms-tip-title{color:var(--ink);font-weight:600}
.ms-atlas :is(.ms-tip-text,.ms-tip-meta){color:var(--muted)}
.ms-atlas .ms-tip-dust{opacity:1}
.ms-atlas .sr-only{position:absolute;width:1px;height:1px;clip-path:inset(50%);overflow:hidden;white-space:nowrap}
/* 情绪表格 */
.ms-atlas .m-sheet{position:relative;isolation:isolate;display:grid;grid-template-rows:78px minmax(260px,1fr) 104px;gap:12px;min-height:0;padding:18px 40px 20px;overflow:auto;overscroll-behavior:contain}
.ms-atlas .m-sheet .grid-paper{z-index:0}
.ms-atlas .m-heading,.ms-atlas .m-layout,.ms-atlas .m-history{position:relative;z-index:1}
.ms-atlas .m-heading{display:flex;justify-content:space-between;align-items:center;gap:16px}
.ms-atlas .m-heading h1{font:600 var(--xl)/1 var(--serif);letter-spacing:.035em;margin:8px 0 0;color:var(--ink)}
.ms-atlas .m-owner{padding:6px 0 0 12px;border-top:2px solid var(--ink);color:var(--muted);font:var(--s)/1.35 var(--mono);letter-spacing:.075em;white-space:nowrap}
.ms-atlas .m-layout{display:grid;grid-template-columns:minmax(0,1.55fr) minmax(286px,1fr);gap:24px;min-height:0}
.ms-atlas .m-figure,.ms-atlas .m-table-wrap{min-height:0;border-top:2px solid var(--ink);position:relative}
.ms-atlas .m-figure{display:grid;grid-template-rows:36px minmax(0,1fr) 44px}
.ms-atlas .m-table-wrap{background:var(--paper-plate);padding:0 12px;overflow:auto}
.ms-atlas .m-section-tag{display:flex;justify-content:space-between;align-items:center;gap:8px;min-height:32px;color:var(--muted);font:var(--s)/1.4 var(--mono);letter-spacing:.045em;white-space:nowrap}
.ms-atlas .m-section-tag b{color:var(--blue-deep);font-weight:600}
.ms-atlas .m-figure svg{width:100%;height:100%;display:block;overflow:visible;color:var(--blue)}
.ms-atlas .m-axis-hit{cursor:pointer;outline:none}
.ms-atlas .m-axis-hit:focus-visible polygon{stroke:var(--blue);stroke-width:1.3;stroke-dasharray:3 3}
.ms-atlas .m-lead-score{cursor:pointer;outline:none}
.ms-atlas .m-lead-score:focus-visible{outline:2px solid var(--blue);outline-offset:3px;stroke:var(--blue);stroke-width:5}
.ms-atlas .m-lead-score:hover{text-decoration:underline}
.ms-atlas .m-note{display:flex;align-items:center;gap:12px;color:var(--muted);font-size:var(--s);border-top:1px solid var(--rule);background:var(--paper);padding:0 4px}
.ms-atlas .m-note span{font:600 var(--s)/1.2 var(--mono);color:var(--blue-deep);white-space:nowrap}
.ms-atlas .m-note p{margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ms-atlas .m-state{display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 8px;border-bottom:1px solid var(--rule);min-height:30px;color:var(--muted);font-size:var(--s)}
.ms-atlas .m-state strong{color:var(--ink);font-size:var(--l);letter-spacing:.12em;font-weight:600;min-width:0}
.ms-atlas .m-state .ms-btn{min-height:28px;padding:0 8px;font-size:var(--s);white-space:nowrap}
.ms-atlas .m-state>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ms-atlas .m-mood-basis{margin:0;padding:6px 0 5px;color:var(--muted);font-size:var(--s);line-height:1.55}
.ms-atlas .m-mood-basis strong{display:inline;color:var(--blue-deep);font:600 10px/1.5 var(--mono);letter-spacing:.08em;margin-right:6px}
.ms-atlas .m-mood-basis span{display:inline}
.ms-atlas .m-mood-fine{margin:0;padding:0 0 6px;border-bottom:1px solid var(--rule);color:var(--muted);font-size:var(--s);line-height:1.55}
.ms-atlas .m-mood-fine summary{cursor:pointer;color:var(--blue-deep);font:600 10px/1.5 var(--mono);letter-spacing:.08em}
.ms-atlas .m-mood-fine p{margin:4px 0 0;padding:4px 0 4px 9px;border-left:1px solid var(--rule)}
.ms-atlas .m-table{width:100%;border-collapse:collapse;table-layout:fixed;text-align:left;font-size:var(--m)}
.ms-atlas .m-table th{font-size:var(--s);font-weight:500;color:var(--muted);height:23px;border:0;padding:0}
.ms-atlas .m-table th:first-child{width:92px}
.ms-atlas .m-table th:last-child{width:44px;text-align:right}
.ms-atlas .m-table td{padding:0;border:0;border-top:1px solid color-mix(in srgb,var(--rule) 52%,transparent)}
/* 行首是 th，但确认稿这里画的是普通单元格：不加这条，左侧维度列会缺一条横线、整行矮 1.6px */
.ms-atlas .m-table tbody th{height:auto;padding:0;border:0;border-top:1px solid color-mix(in srgb,var(--rule) 52%,transparent);font-weight:400;font-size:var(--m);color:var(--ink);text-align:left}
.ms-atlas .m-table tr.on td{background:color-mix(in srgb,var(--blue) 9%,var(--paper-plate))}
.ms-atlas .m-table td b{display:block;text-align:right;font:600 var(--m)/1 var(--mono);color:var(--blue-deep);padding-right:6px}
.ms-atlas .m-table button{border:0;min-height:32px;height:32px;display:flex;align-items:center;gap:7px;padding:0 6px;width:100%;text-align:left;background:transparent;white-space:nowrap;position:relative;color:var(--ink);font-size:var(--m)}
.ms-atlas .m-table button:hover,.ms-atlas .m-table button[aria-pressed="true"]{color:var(--blue-deep);background:transparent;font-weight:600;border:0}
.ms-atlas .m-table button span{font:var(--s)/1 var(--mono);color:var(--muted)}
.ms-atlas .m-track{height:7px;margin:0 8px 0 0;display:block;background:repeating-linear-gradient(90deg,transparent 0,transparent calc(25% - 1px),var(--rule) calc(25% - 1px),var(--rule) 25%);border-bottom:1px solid var(--rule)}
.ms-atlas .m-track i{display:block;height:100%;width:var(--value);background:var(--blue);opacity:.48}
.ms-atlas .m-table tr.on .m-track i{opacity:1}
.ms-atlas .m-table button .m-dim-plus{margin-left:auto;font-size:var(--s);line-height:1;color:var(--muted);opacity:.55;transition:opacity .16s}
.ms-atlas .m-table button:hover .m-dim-plus,.ms-atlas .m-table button[aria-pressed="true"] .m-dim-plus{opacity:1;color:var(--blue-deep)}
.ms-atlas .m-table tr.is-open td{border-top-color:color-mix(in srgb,var(--blue) 30%,transparent)}
.ms-atlas .m-table tr.is-open button[aria-pressed="true"]{color:var(--blue-deep);font-weight:600}
.ms-atlas .m-table button.m-score{display:flex;align-items:center;justify-content:flex-end;width:100%;height:32px;min-height:32px;padding:0 6px 0 0;text-align:right;font:600 var(--m)/1 var(--mono);color:var(--blue-deep);background:transparent;border:0;white-space:nowrap}
.ms-atlas .m-table button.m-score:hover,.ms-atlas .m-table button.m-score[aria-pressed="true"]{color:var(--blue-deep);background:transparent;font-weight:600;border:0}
.ms-atlas .m-table button.m-score:focus-visible{outline:2px solid var(--blue);outline-offset:2px}
.ms-atlas .m-dim-row{scroll-margin-block:12px}
.ms-atlas .m-dim-row td{border-top:0!important;padding:0 0 7px}
.ms-atlas .m-dim-note{display:flex;flex-direction:column;gap:3px;margin:0 0 0 6px;padding:6px 8px 6px 10px;border-left:1px solid color-mix(in srgb,var(--blue) 42%,transparent);background:color-mix(in srgb,var(--blue) 5%,transparent)}
.ms-atlas .m-dim-note p{margin:0;display:flex;align-items:baseline;gap:6px;font-size:11.5px;line-height:1.55;color:color-mix(in srgb,var(--ink) 62%,var(--paper-plate))}
.ms-atlas .m-dim-note p i{flex:none;font-style:normal;font:600 10px/1.5 var(--mono);letter-spacing:.4px;color:var(--muted);min-width:34px}
.ms-atlas .m-dim-note p.is-on{color:var(--blue-deep);font-weight:600}
.ms-atlas .m-dim-note p.is-on i{color:var(--blue-deep)}
.ms-atlas .m-dim-note p em{margin-left:auto;font-style:normal;font:var(--s)/1 var(--mono);color:var(--muted);opacity:.7}
.ms-atlas .m-dim-note .m-dim-what{color:var(--muted);padding-bottom:2px}
.ms-atlas .m-dim-note .m-dim-what i{color:var(--blue-deep);opacity:.85}
.ms-atlas .m-history{padding:0 12px;background:var(--paper-plate);border-top:2px solid var(--ink);min-width:0}
.ms-atlas .m-time{position:relative;height:62px;margin:0 10px}
.ms-atlas .m-time>svg{position:absolute;top:0;left:0;right:0;width:100%;height:48px;display:block;pointer-events:none}
.ms-atlas .m-days{position:absolute;inset:0;display:grid;grid-template-columns:repeat(7,minmax(0,1fr))}
.ms-atlas .m-days button{position:relative;min-width:0;height:100%;background:transparent;border:none;padding:0 2px;display:flex;align-items:flex-end;justify-content:center;gap:4px;font:var(--s)/1.2 var(--mono);white-space:nowrap;color:var(--muted)}
.ms-atlas .m-day-point{position:absolute;left:50%;transform:translate(-50%,-50%);width:6px;height:6px;box-sizing:border-box;border-radius:50%;border:1px solid var(--blue);background:var(--paper-plate);pointer-events:none}
.ms-atlas .m-days button[aria-pressed="true"] .m-day-point{width:8px;height:8px;background:var(--blue)}
.ms-atlas .m-day-value{color:var(--blue-deep);font-variant-numeric:tabular-nums}
.ms-atlas .m-days .is-missing .m-day-value{color:var(--muted)}
.ms-atlas .m-days button:hover,.ms-atlas .m-days button[aria-pressed="true"]{color:var(--blue-deep);border:none;background:color-mix(in srgb,var(--blue) 9%,transparent);font-weight:600}
.ms-atlas .m-days button:disabled{color:color-mix(in srgb,var(--muted) 55%,transparent);cursor:default}
@container (max-width:760px){
  .ms-atlas .m-layout{grid-template-columns:minmax(0,1fr);gap:14px;min-height:auto}
  .ms-atlas .m-sheet{overflow-x:hidden;overflow-y:auto;overscroll-behavior:contain;padding:12px 14px 16px;gap:10px;grid-template-rows:auto auto auto;align-content:start}
  .ms-atlas .m-sheet .m-figure{min-height:300px}
  .ms-atlas .m-sheet .m-table-wrap{overflow:visible}
  .ms-atlas .m-sheet .m-history{min-height:96px}
  .ms-atlas .field-head{flex-wrap:wrap;align-content:center;min-height:64px;padding-block:4px}
  .ms-atlas .head-tools{flex:1 1 100%;width:100%;flex-wrap:wrap;justify-content:flex-end}
  .ms-atlas .view-nav{display:flex;order:10;flex:1 0 100%;width:100%;min-width:0;margin-left:0;gap:4px;padding-top:4px;border-top:1px solid var(--rule);overflow-x:auto;overflow-y:hidden;scrollbar-width:none;overscroll-behavior-x:contain}
  .ms-atlas .view-nav::-webkit-scrollbar{display:none}
  .ms-atlas .view-nav .m-nav-link{flex:1 1 0;min-width:72px;min-height:34px;padding:0 10px;font-size:11px}
  .ms-atlas .caption h1,.ms-atlas .m-heading h1{font-size:38px}
  .ms-atlas .ms-card,.ms-atlas .record{width:calc(100% - 48px);right:24px}
  .ms-atlas .kind-document,.ms-atlas .m-kind-document{display:none}
  .ms-atlas .foot-hint,.ms-atlas .tt-label{display:none}
  .ms-atlas .caption{left:24px;top:24px}
  .ms-atlas .sheet-id{right:24px;top:26px}
  .ms-atlas .readout{left:24px;bottom:24px}
  .ms-atlas .scale{right:24px;bottom:24px;display:none}
}
@container (max-width:560px){
  .ms-atlas .identity small,.ms-atlas .specimen,.ms-atlas .m-tool-btn,.ms-atlas .m-icon-btn:not(.m-full-btn){display:none}
  .ms-atlas .m-nav-link{min-width:0;padding:0 8px;font-size:var(--s)}
  .ms-atlas .kinds,.ms-atlas .m-day-value{display:none}
  .ms-atlas .field-head,.ms-atlas .field-foot{padding:0 10px;gap:6px}
  .ms-atlas .field-head{flex-wrap:wrap;align-content:center;min-height:64px;padding-block:4px}
  .ms-atlas .identity{gap:4px;flex:0 0 auto;min-width:0;overflow:hidden}
  .ms-atlas .identity strong{font-size:var(--s);letter-spacing:0;white-space:nowrap}
  .ms-atlas .identity svg{width:20px;height:20px;flex:none}
  .ms-atlas .scope-nav{padding-left:4px}
  .ms-atlas .head-tools{gap:4px;flex:1 1 100%;width:100%;flex-wrap:wrap;justify-content:flex-end}
  .ms-atlas .view-nav{display:flex;order:10;flex:1 0 100%;width:100%;min-width:0;margin-left:0;gap:4px;padding-top:4px;border-top:1px solid var(--rule);overflow-x:auto;overflow-y:hidden;scrollbar-width:none;overscroll-behavior-x:contain}
  .ms-atlas .view-nav::-webkit-scrollbar{display:none}
  .ms-atlas .view-nav .m-nav-link{flex:1 1 0;min-width:72px;min-height:34px;padding:0 10px;font-size:11px}
  .ms-atlas .sheet-id{display:none}
}
@media (prefers-reduced-motion:reduce){.ms-atlas *{animation:none!important;transition:none!important}}
/* 钴蓝笔触：临时画布只在动效期间存在，结束后移除，不影响任何点击与键盘 */
.ms-atlas .ink-pen{position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none;z-index:1}
.ms-atlas .ink-pen-mood{z-index:2}
.ms-atlas .ink-pen-enter{right:auto;bottom:auto;z-index:10010;border-radius:inherit}
/* 描线期间把原生画面压住，等笔触推进到一起淡入；标题与图签始终在上层不参与淡出 */
.ms-atlas.ink-pending .ms-canvas{opacity:var(--ink-alpha,0);pointer-events:none}
.ms-atlas.ink-pending .readout{opacity:var(--ink-alpha,0)}
.ms-atlas.ink-pending .scale{pointer-events:none}
.ms-atlas.ink-pending :is(.caption,.sheet-id){z-index:2}
.ms-atlas.ink-pending:not(.ink-wait) .ms-state:not(.ms-state-error){opacity:0;pointer-events:none}
.ms-atlas.ink-mood .m-figure{opacity:var(--ink-figure,0)}
.ms-atlas.ink-mood .m-table-wrap{opacity:var(--ink-table,0)}
.ms-atlas.ink-mood .m-history{opacity:var(--ink-history,0)}
.ms-atlas.ink-mood :is(.m-figure,.m-table-wrap,.m-history){pointer-events:none}
.ms-atlas .ink-panel{opacity:var(--ink-panel-alpha,0)}
.ms-atlas .ms-modal-mask.ink-mask{background:rgba(3,6,14,var(--ink-mask-alpha,0))}
@container (max-width:760px){.ms-atlas .scale{display:flex;right:12px;bottom:12px}.ms-atlas .scale button{min-height:44px}.ms-atlas .scale output{min-width:43px}.ms-atlas:not([data-atlas-mode="blueprint"]) .readout{left:12px;bottom:66px}}
@container (max-width:360px){.ms-atlas[data-atlas-mode="blueprint"] .readout{left:12px;bottom:64px}}
@media (prefers-reduced-motion:reduce){.ms-atlas .ink-pen{display:none}.ms-atlas .ink-pen-enter{display:none}.ms-atlas .ink-panel{opacity:1}.ms-atlas .ms-event-sheet{opacity:1}.ms-atlas .ms-modal-mask.ink-mask{background:rgba(3,6,14,.66)}.ms-atlas.ink-pending .ms-canvas,.ms-atlas.ink-pending .readout{opacity:1}.ms-atlas.ink-mood .m-figure,.ms-atlas.ink-mood .m-table-wrap,.ms-atlas.ink-mood .m-history{opacity:1}}
`


    // Top plate uses the existing atlas paper and rule inks. Container queries
    // follow the actual map width (including sidebar and full-screen changes).
    var CORE_CSS = `
.ms-atlas .mc-panel{
  --mc-accent:color-mix(in srgb,var(--blue-deep) 85%,var(--dsw-alias-brand-primary,var(--blue)));
  --mc-line:color-mix(in srgb,var(--rule) 78%,transparent);
  position:absolute;z-index:1;top:88px;left:279px;right:249px;max-width:900px;margin-inline:auto;
  display:flex;flex-direction:column;min-width:0;max-height:calc(100% - 164px);overflow:hidden;
  font:var(--s)/1.4 var(--sans);color:var(--ink);font-variant-numeric:tabular-nums;
  background:color-mix(in srgb,var(--paper-plate) 78%,transparent);backdrop-filter:blur(1.5px);
  border-block:1px solid var(--mc-line);border-top:2px solid var(--ink);
}
.ms-atlas .mc-panel button,.ms-atlas .mc-panel select{min-width:0;min-height:32px;padding:4px 9px;font:inherit;color:var(--mc-accent);background:transparent;border:1px solid var(--mc-line);cursor:pointer}
.ms-atlas .mc-panel button:enabled:hover,.ms-atlas .mc-panel button[aria-pressed=true]{background:var(--mc-accent);border-color:var(--mc-accent);color:var(--paper-plate)}
.ms-atlas .mc-panel :disabled{opacity:.55;cursor:default}
.ms-atlas .mc-panel :focus-visible{outline:2px solid var(--blue);outline-offset:-2px}
.ms-atlas .mc-bar{display:flex;align-items:center;gap:14px;padding-left:13px;border-bottom:1px solid var(--mc-line);flex:none;min-height:32px}
.ms-atlas .mc-bar>b{display:flex;align-items:center;gap:8px;white-space:nowrap;letter-spacing:.08em;font:600 12px/1 var(--mono);color:var(--mc-accent)}
.ms-atlas .mc-bar>b::before{content:'';width:7px;height:7px;background:var(--blue)}
.ms-atlas .mc-status{flex:1;min-width:0;text-overflow:ellipsis;overflow:hidden;white-space:nowrap;color:var(--muted)}
.ms-atlas .mc-status i{display:inline-block;vertical-align:1px;width:6px;height:6px;border-radius:50%;margin-right:6px;background:var(--mc-accent)}
.ms-atlas .mc-compact{display:none}
.ms-atlas .mc-feedback{max-width:52%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--mc-accent)}
.ms-atlas .mc-bar [data-error=true]{color:var(--dsw-alias-state-error,var(--ink));font-weight:600}
.ms-atlas .mc-status[data-error=true] i{background:currentColor}
.ms-atlas .mc-panel .mc-toggle{margin-left:auto;white-space:nowrap;border:0;border-left:1px solid var(--mc-line);padding:4px 14px;min-width:68px}
.ms-atlas .mc-metrics{display:grid;grid-template-columns:1fr 1fr 1.55fr 1fr;align-items:stretch;margin:6px 0;flex:none}
.ms-atlas .mc-panel .mc-cell{display:flex;position:relative;min-width:0;flex-direction:column;justify-content:center;align-items:stretch;height:46px;padding:1px 14px 5px;text-align:left;border:0;border-left:1px solid var(--mc-line);gap:3px;color:var(--mc-accent)}
.ms-atlas .mc-panel .mc-cell:first-child{border:0}
.ms-atlas .mc-cell>span:first-child{color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ms-atlas .mc-panel button.mc-cell:hover span{color:inherit}
.ms-atlas .mc-cell>strong{font:600 17px/21px var(--mono);white-space:nowrap}
.ms-atlas .mc-panel .mc-mode select{font:600 14px/21px var(--sans);min-height:21px;padding:0;border:0;max-width:126px;color-scheme:light}
.ms-atlas .mc-rule{position:relative;display:block;height:4px;overflow:hidden;background:var(--mc-line)}
.ms-atlas .mc-rule i{display:block;height:100%;background:currentColor;transition:width .25s ease}
.ms-atlas .mc-cell .mc-rule{position:absolute;height:3px;bottom:0;left:14px;right:14px}
.ms-atlas .mc-busy .mc-status i{animation:mc-pulse 1.25s ease-in-out infinite alternate}
.ms-atlas .mc-busy .mc-rule:after{content:'';position:absolute;inset:0 auto 0 0;width:24%;background:var(--blue-soft);animation:mc-scan 1.6s ease-in-out infinite}
@keyframes mc-pulse{to{opacity:.25}}
@keyframes mc-scan{from{transform:translateX(-100%)}to{transform:translateX(425%)}}
.ms-atlas .mc-shade{position:absolute;inset:0;z-index:80;backdrop-filter:blur(2px);background:color-mix(in srgb,var(--paper) 38%,transparent)}
.ms-atlas .mc-panel.mc-open{z-index:81;background:var(--paper-plate);border-inline:1px solid var(--rule);border-bottom-color:var(--rule);box-shadow:0 12px 40px color-mix(in srgb,var(--ink) 12%,transparent);animation:mc-unfold .23s ease-out}
@keyframes mc-unfold{from{clip-path:inset(0 0 calc(100% - 94px))}to{clip-path:inset(0)}}
.ms-atlas .mc-tabs{display:flex;flex:none;border-block:1px solid var(--mc-line);overflow:auto;scrollbar-width:thin}
.ms-atlas .mc-tabs button{border:0;flex:1 0 auto;min-height:38px;white-space:nowrap}
.ms-atlas .mc-body{min-height:0;overflow:auto;overscroll-behavior:contain;padding:14px 18px 18px;font:13px/1.6 var(--sans);scrollbar-width:thin;overflow-wrap:anywhere}
.ms-atlas .mc-body h3{margin:0 0 8px;font:600 14px/1.6 var(--sans);color:var(--mc-accent)}
.ms-atlas .mc-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:22px;border-bottom:1px solid var(--mc-line);padding-bottom:10px;margin-bottom:12px}
.ms-atlas .mc-note{color:var(--muted);margin:7px 0;font:12px/1.65 var(--sans)}
.ms-atlas .mc-row{display:flex;align-items:baseline;gap:16px;justify-content:space-between;padding:4px 0}
.ms-atlas .mc-row :last-child{color:var(--mc-accent);white-space:nowrap;font-variant-numeric:tabular-nums}
.ms-atlas .mc-spark{display:block;width:100%;height:68px;color:var(--blue)}
.ms-atlas .mc-parts>div{display:grid;grid-template-columns:minmax(5em,auto) 1fr 3.8em;align-items:center;gap:8px;min-height:27px;color:var(--mc-accent)}
.ms-atlas .mc-parts b{text-align:right;font-family:var(--mono)}
.ms-atlas .mc-choices{display:flex;gap:5px;flex-wrap:wrap;margin:8px 0}
.ms-atlas .mc-choices button{flex:1 0 auto;white-space:nowrap}
.ms-atlas .mc-slider{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin:12px 0}
.ms-atlas .mc-slider label{display:flex;align-items:center;gap:12px;white-space:nowrap;flex:1 0 min(240px,100%);min-width:0}
.ms-atlas .mc-slider input{flex:1;min-width:34px;width:100%;height:28px;accent-color:var(--blue);cursor:pointer}
.ms-atlas .mc-body summary{cursor:pointer;padding:7px 0;color:var(--mc-accent)}
.ms-atlas .mc-list{padding-left:22px;margin:6px 0 16px}
.ms-atlas .mc-list li{padding:5px 0;border-bottom:1px solid var(--mc-line)}
.ms-atlas .mc-list p{margin:3px 0;color:var(--muted)}
.ms-atlas .m-more>div{max-height:min(65vh,490px);overflow-y:auto;overscroll-behavior:contain}
@container (max-width:1100px){
  .ms-atlas:has(.mc-panel) .sheet-id{display:none}
  .ms-atlas .mc-panel{right:32px}
  .ms-atlas .mc-panel.mc-open{left:5%;right:5%;max-width:820px}
}
@container (max-width:860px){
  .ms-atlas .field-head{overflow-x:auto;scrollbar-width:thin}
  .ms-atlas .field-head .specimen{display:none}
  .ms-atlas .mc-panel:not(.mc-open){left:232px;right:20px}
  .ms-atlas:has(.mc-panel) .caption h1{font-size:38px}
  .ms-atlas .mc-panel .mc-cell{padding-inline:9px}
  .ms-atlas .mc-cell>strong{font-size:14px}
  .ms-atlas .mc-cell .mc-rule{left:9px;right:9px}
}
@container (max-width:740px){
  .ms-atlas .field-foot .hint{display:none}
  .ms-atlas .foot-tools{min-width:0;max-width:100%;gap:4px}
  .ms-atlas .foot-sheets{flex:1 1 auto;min-width:0;overflow-x:auto;scrollbar-width:thin}
  .ms-atlas .foot-sheets .m-sheet-btn,.ms-atlas .foot-tools .m-demo{flex:none;padding-inline:8px;font-size:var(--s)}
  .ms-atlas .mc-panel:not(.mc-open){left:208px;right:14px}
  .ms-atlas .mc-panel:not(.mc-open) .mc-today{display:none}
  .ms-atlas .mc-panel:not(.mc-open) .mc-metrics{grid-template-columns:1fr 1.55fr 1fr}
  .ms-atlas .mc-panel.mc-open{top:22px;left:14px;right:14px;max-height:calc(100% - 44px)}
  .ms-atlas .mc-grid{grid-template-columns:1fr;gap:10px}
  .ms-atlas .mc-bar{gap:7px;padding-left:8px}
  .ms-atlas .mc-panel:not(.mc-open) .mc-bar>b{display:none}
}
@container (max-width:560px){
  .ms-atlas .foot-tools{width:100%}
  .ms-atlas .foot-tools .m-more summary{padding-inline:9px;font-size:var(--s)}
  .ms-atlas .mc-panel:not(.mc-open){top:84px;left:196px;right:14px}
  .ms-atlas .mc-panel:not(.mc-open) .mc-metrics{grid-template-columns:1fr 1.6fr}
  .ms-atlas .mc-panel:not(.mc-open) .mc-mode{display:none}
  .ms-atlas .mc-panel.mc-open .mc-metrics{grid-template-columns:1fr 1.5fr;row-gap:6px}
  .ms-atlas .mc-panel.mc-open .mc-bar>b{display:none}
  .ms-atlas .mc-panel.mc-open .mc-cell{padding-inline:7px}
  .ms-atlas .mc-panel.mc-open .mc-budget{order:2}
  .ms-atlas .mc-panel.mc-open .mc-mode{order:2}
  .ms-atlas .mc-body{padding:10px 12px 16px}
  .ms-atlas .mc-tabs{flex-wrap:wrap}
  .ms-atlas .mc-tabs button{min-height:32px;padding-inline:5px}
}
@container (max-width:455px){
  .ms-atlas .mc-panel:not(.mc-open){left:auto;max-width:calc(100% - 198px)}
  .ms-atlas .mc-panel:not(.mc-open) .mc-metrics,.ms-atlas .mc-panel:not(.mc-open) .mc-status{display:none}
  .ms-atlas .mc-panel:not(.mc-open) .mc-bar{padding:0}
  .ms-atlas .mc-panel:not(.mc-open) .mc-toggle{border:0}
  .ms-atlas .mc-panel:not(.mc-open) .mc-action,.ms-atlas .mc-panel:not(.mc-open) .mc-feedback{display:none}
  .ms-atlas .mc-panel:not(.mc-open) .mc-compact{display:inline}
}
@media (max-height:520px){.ms-atlas .mc-panel.mc-open{top:8px;max-height:calc(100% - 16px);overflow:auto}.ms-atlas .mc-open .mc-bar{position:sticky;top:0;background:var(--paper-plate);z-index:1}.ms-atlas .mc-body{flex:none}}
`

    // ---------- 侧栏按钮 ----------
    function SidebarIcon(props) {
      var active = props && props.active
      return h('span', { className: active ? 'ms-nav ms-nav-on' : 'ms-nav', title: DISPLAY_NAME },
        h('svg', { width: 17, height: 17, viewBox: '0 0 24 24', fill: 'none' },
          h('circle', { cx: 12, cy: 12, r: 3.1, fill: 'currentColor' }),
          h('ellipse', { cx: 12, cy: 12, rx: 9.2, ry: 4.6, stroke: 'currentColor', strokeWidth: 1.1, opacity: 0.65 }),
          h('ellipse', { cx: 12, cy: 12, rx: 5.6, ry: 9.2, stroke: 'currentColor', strokeWidth: 1.1, opacity: 0.35 }),
          h('circle', { cx: 21.2, cy: 12, r: 1.5, fill: 'currentColor' })
        )
      )
    }

    // 0.2.2 轨迹回放失效（纯函数；不依赖 DOM/React，供两端与测试共用）
    function recallPlaybackIds(value){
      const raw=Array.isArray(value)?value:null
      if(!raw)return null
      const out=[],seen=new Set()
      for(const item of raw){if(typeof item==='string'&&item&&!seen.has(item)){seen.add(item);out.push(item)}}
      return out
    }
    function recallPlaybackEventMap(events){
      const map=new Map()
      if(!Array.isArray(events))return map
      for(const event of events){
        if(!event||typeof event!=='object'||typeof event.key!=='string'||!event.key)continue
        const ids=recallPlaybackIds(event.ids)
        if(ids===null)continue
        map.set(event.key,ids)
      }
      return map
    }
    function recallPlaybackMatches(round){
      if(!Array.isArray(round?.matches))return null
      const out=[]
      for(const match of round.matches){
        const r=match&&match.r,id=r&&(r.sourceId!==undefined?r.sourceId:r.id)
        if(typeof id!=='string'||!id)return null
        out.push(id)
      }
      return recallPlaybackIds(out)
    }
    function recallPlaybackStatus(round,events){
      if(!round||round.byId!==true)return {state:'none',valid:true,key:typeof round?.key==='string'?round.key:''}
      const key=typeof round.key==='string'?round.key:''
      const current=recallPlaybackEventMap(events).get(key)
      if(!current)return {state:'missing',valid:false,key}
      const recorded=recallPlaybackIds(round.ids!==undefined?round.ids:recallPlaybackMatches(round))
      if(!recorded||recorded.length!==current.length||recorded.some((id,index)=>id!==current[index]))return {state:'changed',valid:false,key}
      return {state:'valid',valid:true,key}
    }
    function recallPlaybackEqual(left,right){
      if(!left||!right||left.key!==right.key||left.byId!==right.byId)return false
      const li=recallPlaybackIds(left.ids!==undefined?left.ids:recallPlaybackMatches(left))
      const ri=recallPlaybackIds(right.ids!==undefined?right.ids:recallPlaybackMatches(right))
      if((li===null)!==(ri===null))return false
      if(li&&ri&&(li.length!==ri.length||li.some((id,index)=>id!==ri[index])))return false
      if((left.keep??0)!==(right.keep??0))return false
      const lm=Array.isArray(left.matches)?left.matches:[],rm=Array.isArray(right.matches)?right.matches:[]
      if(lm.length!==rm.length)return false
      return lm.every((match,index)=>{const a=match?.r,b=rm[index]?.r;return a===b||(!!a&&!!b&&a.sourceId!==undefined&&a.sourceId===b.sourceId)})
    }

    var CLASSIC_CSS = [
      '.ms-atlas.mb-classic{--mb-fallback-paper:#f3f7fd;--mb-fallback-plate:#fff;--mb-fallback-ink:#122d55;--mb-fallback-quiet:#405b80;--mb-fallback-rim:#a9c4e9;--mb-fallback-accent:#245da6;--mb-fallback-danger:#a12828;--mb-paper:var(--dsw-alias-bg-layer-1,var(--mb-fallback-paper));--mb-plate:var(--dsw-alias-bg-layer-2,var(--mb-fallback-plate));--mb-ink:var(--dsw-alias-label-primary,var(--mb-fallback-ink));--mb-quiet:var(--dsw-alias-label-secondary,var(--mb-fallback-quiet));--mb-rim:var(--dsw-alias-border-l1,var(--mb-fallback-rim));--mb-accent:var(--dsw-alias-brand-primary,var(--mb-fallback-accent));--mb-danger:var(--dsw-alias-state-error-primary,var(--mb-fallback-danger));--mb-grid:color-mix(in srgb,var(--mb-accent) 11%,transparent);--mb-wash:color-mix(in srgb,var(--mb-accent) 5%,var(--mb-paper));color-scheme:light;',
      '--paper:var(--mb-paper);--paper-plate:var(--mb-plate);--ink:var(--mb-ink);--muted:var(--mb-quiet);--blue:var(--mb-accent);--blue-deep:var(--mb-accent);--blue-soft:var(--mb-rim);--rule:var(--mb-rim);--mc-accent:var(--mb-accent);color:var(--mb-ink);background:var(--mb-paper);-webkit-font-smoothing:antialiased}',
      '.ms-atlas.mb-classic[data-brain-tone="dark"]{--mb-fallback-paper:#0d1b2d;--mb-fallback-plate:#132840;--mb-fallback-ink:#e9f3ff;--mb-fallback-quiet:#afc8e6;--mb-fallback-rim:#385b85;--mb-fallback-accent:#83c5ff;--mb-fallback-danger:#ffb4b4;color-scheme:dark}',
      '.ms-atlas.mb-classic[data-brain-tone="light"]{--mb-fallback-paper:#f3f7fd;--mb-fallback-plate:#fff;--mb-fallback-ink:#122d55;--mb-fallback-quiet:#405b80;--mb-fallback-rim:#a9c4e9;--mb-fallback-accent:#245da6;--mb-fallback-danger:#a12828;color-scheme:light}',
      '.ms-atlas.mb-classic .field-head,.ms-atlas.mb-classic .field-foot{background:var(--mb-plate);border-color:var(--mb-rim)}',
      '.ms-atlas.mb-classic .field-head{padding-left:26px;padding-right:22px;gap:14px}',
      '.ms-atlas.mb-classic .identity{gap:11px}.ms-atlas.mb-classic .identity strong{letter-spacing:.14em}.ms-atlas.mb-classic .identity small{letter-spacing:.17em;color:var(--mb-accent)}',
      '.ms-atlas.mb-classic .identity svg{stroke:var(--mb-accent);width:33px;height:33px}',
      '.ms-atlas.mb-classic .scope-nav{padding-left:14px;border-color:var(--mb-rim)}',
      '.ms-atlas.mb-classic .head-tools{gap:7px}',
      '.ms-atlas.mb-classic .specimen{font-size:11px;letter-spacing:.1em;margin-right:4px}',
      '.ms-atlas.mb-classic .m-skin-btn{border-color:var(--mb-accent);background:var(--mb-wash);color:var(--mb-accent);font-weight:600;padding-inline:12px}',
      '.ms-atlas.mb-classic .m-skin-btn:hover{background:var(--mb-accent);color:var(--mb-plate)}',
      '.ms-atlas.mb-classic button{transition:background-color .14s,border-color .14s,color .14s}',
      '.ms-atlas.mb-classic .m-tool-btn[aria-pressed="true"],.ms-atlas.mb-classic .m-nav-link.is-on{background:var(--mb-accent);border-color:var(--mb-accent);color:var(--mb-plate)}',
      '.ms-atlas.mb-classic .view-nav .m-nav-link.is-on{background:var(--mb-wash);color:var(--mb-accent);border-color:var(--mb-rim)}',
      '.ms-atlas.mb-classic .m-kind.is-on{color:var(--mb-accent);background:var(--mb-wash);border-color:var(--mb-rim)}',
      '.ms-atlas.mb-classic .plate{background:var(--mb-paper)}',
      '.ms-atlas.mb-classic .plate::before{content:"";position:absolute;inset:0;pointer-events:none;background:linear-gradient(148deg,transparent 15%,var(--mb-wash) 49%,transparent 71%);opacity:.38}',
      '.ms-atlas.mb-classic .grid-paper{border:1px solid var(--mb-rim);opacity:.56;inset:14px}',
      '.ms-atlas.mb-classic .caption{left:42px;top:42px;min-width:0;max-width:min(240px,36%);padding:0 14px 13px 15px;border-left:2px solid var(--mb-accent);background:linear-gradient(90deg,var(--mb-paper) 70%,transparent)}',
      '.ms-atlas.mb-classic .caption h1{font-size:clamp(32px,3.7vw,50px);font-weight:650;letter-spacing:.055em;line-height:1.22;margin:11px 0 7px}',
      '.ms-atlas.mb-classic .caption p{font-size:11px;letter-spacing:.045em;white-space:nowrap}',
      '.ms-atlas.mb-classic .tag{font-size:10px;letter-spacing:.13em;color:var(--mb-accent)}',
      '.ms-atlas.mb-classic .tag b{background:var(--mb-accent);width:20px}',
      '.ms-atlas.mb-classic .sheet-id{top:46px;right:38px;border-top:1px solid var(--mb-accent);border-bottom:1px solid var(--mb-rim);background:var(--mb-paper);font-size:10px;letter-spacing:.11em;padding:9px 0 8px 14px}',
      '.ms-atlas.mb-classic .sheet-id i{background:var(--mb-accent);width:5px;height:5px}',
      '.ms-atlas.mb-classic .readout{bottom:30px;left:42px;border:1px solid var(--mb-rim);border-left:2px solid var(--mb-accent);background:var(--mb-plate);padding:9px 12px;box-shadow:0 5px 16px color-mix(in srgb,var(--mb-rim) 14%,transparent)}',
      '.ms-atlas.mb-classic .readout strong{color:var(--mb-accent);font-size:17px;letter-spacing:.02em}.ms-atlas.mb-classic .readout i{border-color:var(--mb-rim);height:14px}',
      '.ms-atlas.mb-classic .scale{right:38px;bottom:30px;background:var(--mb-plate);border-color:var(--mb-rim);box-shadow:0 5px 16px color-mix(in srgb,var(--mb-rim) 14%,transparent)}',
      '.ms-atlas.mb-classic .scale button{color:var(--mb-accent);background:transparent;min-height:42px}.ms-atlas.mb-classic .scale button:hover{background:var(--mb-accent);color:var(--mb-plate)}',
      '.ms-atlas.mb-classic .scale output{font-size:11px;letter-spacing:.05em;color:var(--mb-ink)}',
      '.ms-atlas.mb-classic .field-foot{gap:12px}.ms-atlas.mb-classic .field-foot>.kinds{flex:0 1 auto;gap:3px}',
      '.ms-atlas.mb-classic .m-kind{border-radius:2px;min-height:32px;padding:0 8px}.ms-atlas.mb-classic .m-kind-dot{width:6px;height:6px}',
      '.ms-atlas.mb-classic .foot-hint{font-size:11px;letter-spacing:.025em}',
      '.ms-atlas.mb-classic .foot-sheets{border-color:var(--mb-rim)}.ms-atlas.mb-classic .foot-sheets .m-sheet-btn{font-size:12px;color:var(--mb-ink);padding:0 11px}',
      '.ms-atlas.mb-classic .m-demo{font-size:12px;color:var(--mb-accent);padding:0 10px}',
      '.ms-atlas.mb-classic .m-more summary{font-size:12px;color:var(--mb-ink);padding:0 10px;background:var(--mb-wash);border-color:var(--mb-rim)}',
      '.ms-atlas.mb-classic .mc-panel{--mc-bg:var(--mb-plate);--mc-rule:var(--mb-rim);--mc-ink:var(--mb-ink);--mc-muted:var(--mb-quiet);backdrop-filter:none;box-shadow:0 6px 24px color-mix(in srgb,var(--mb-rim) 28%,transparent);color:var(--mb-ink)}',
      '.ms-atlas.mb-classic .mc-shade{background:color-mix(in srgb,var(--mb-paper) 72%,transparent)}',
      '.ms-atlas.mb-classic :is(.ms-card,.ms-core-card,.ms-modal,.ms-tip){background:var(--mb-plate);color:var(--mb-ink);border-color:var(--mb-rim);box-shadow:0 12px 35px color-mix(in srgb,var(--mb-rim) 25%,transparent)}',
      '.ms-atlas.mb-classic :is(.ms-tip-title,.ms-card-title,.ms-core-card h2,.ms-modal h3){color:var(--mb-ink)}',
      '.ms-atlas.mb-classic .ms-btn{padding:6px 12px;min-height:36px;border-radius:3px;background:var(--mb-plate);color:var(--mb-ink);border-color:var(--mb-rim)}',
      '.ms-atlas.mb-classic .ms-input,.ms-atlas.mb-classic .ms-textarea,.ms-atlas.mb-classic .ms-select{background:var(--mb-paper);color:var(--mb-ink);border-color:var(--mb-rim)}',
      '.ms-atlas.mb-classic .ms-ink,.ms-atlas.mb-classic .ms-rule,.ms-atlas.mb-classic .ms-core-item{border-color:var(--mb-rim)}',
      '.ms-atlas.mb-classic :is(.ms-card-close,.ms-core-item,.ms-event-row){color:var(--mb-ink)}',
      '.ms-atlas.mb-classic :is(.ms-tip-meta,.ms-tip-text,.ms-meter span,.ms-fact dt,.ms-usage-title,.ms-usage-row,.ms-usage-row em,.ms-rel-title,.ms-rel-title em,.ms-sess-at,.ms-rel-empty,.ms-field>span,.ms-tt-label,.ms-state,.ms-core-preview,.ms-core-date,.ms-core-sub,.ms-rel-x){color:var(--mb-quiet)}',
      '.ms-atlas.mb-classic :is(.ms-fact dd,.ms-rel-row,.ms-core-name,.ms-button,.ms-chip){color:var(--mb-ink)}',
      '.ms-atlas.mb-classic :is(.ms-impression,.ms-pill,.ms-timetravel){color:var(--mb-ink);background:var(--mb-wash);border-color:var(--mb-rim)}',
      '.ms-atlas.mb-classic :is(.ms-pill-dim,.ms-pill-dust){color:var(--mb-quiet);background:transparent}',
      '.ms-atlas.mb-classic :is(.ms-card-text,.ms-sess-item){color:var(--mb-ink);background:var(--mb-paper);border-color:var(--mb-rim)}',
      '.ms-atlas.mb-classic .ms-sess-item:hover{color:var(--mb-ink);background:var(--mb-wash)}',
      '.ms-atlas.mb-classic .ms-chip:hover,.ms-atlas.mb-classic .ms-chip-on{color:var(--mb-accent);background:var(--mb-wash)}',
      '.ms-atlas.mb-classic .ms-btn-primary,.ms-atlas.mb-classic .ms-btn-on{color:var(--mb-accent);border-color:var(--mb-accent);background:var(--mb-wash)}',
      '.ms-atlas.mb-classic .ms-btn-danger{color:var(--mb-danger);border-color:var(--mb-danger);background:var(--mb-plate)}',
      '.ms-atlas.mb-classic :is(.ms-btn:hover,.ms-btn:focus-visible){color:var(--mb-accent);border-color:var(--mb-accent);background:var(--mb-wash)}',
      '.ms-atlas.mb-classic :is(.ms-input,.ms-textarea,.ms-select):focus{border-color:var(--mb-accent);outline:1px solid var(--mb-accent)}',
      '.ms-atlas.mb-classic .ms-modal-mask{background:color-mix(in srgb,var(--mb-ink) 35%,transparent)}',
      '.ms-atlas.mb-classic :is(.ms-toast,.ms-future){color:var(--mb-ink);background:var(--mb-plate);border-color:var(--mb-rim)}',
      '.ms-atlas.mb-classic :is(.ms-meter-fill,.ms-radar-bar){background:var(--mb-accent)}',
      '.ms-atlas.mb-classic .mc-mode select{color-scheme:inherit}',
      '.ms-atlas.mb-classic :is(a,button,summary):focus-visible{outline:2px solid var(--mb-accent);outline-offset:3px}',
      '.ms-atlas.mb-classic .mb-trace-note{position:absolute;z-index:8;bottom:84px;right:42px;display:flex;align-items:center;gap:8px;max-width:min(310px,calc(100% - 36px));border:1px solid var(--mb-rim);padding:7px 11px;color:var(--mb-quiet);background:var(--mb-plate);font:11px/1.6 var(--mono);pointer-events:none}',
      '.ms-atlas.mb-classic .mb-trace-note i{display:inline-block;flex:none;width:5px;height:5px;background:var(--mb-accent);transform:rotate(45deg)}',
      '@container (max-width:820px){.ms-atlas.mb-classic .m-tool-btn{padding-inline:9px;font-size:12px}.ms-atlas.mb-classic .m-skin-btn{padding-inline:9px;font-size:12px}.ms-atlas.mb-classic .field-head{gap:8px;padding-inline:14px}.ms-atlas.mb-classic .head-tools{gap:4px}.ms-atlas.mb-classic .identity{gap:7px}.ms-atlas.mb-classic .identity small{display:none}.ms-atlas.mb-classic .scope-nav{padding-left:8px}.ms-atlas.mb-classic .m-nav-link{padding-inline:9px}.ms-atlas.mb-classic .readout,.ms-atlas.mb-classic .mb-trace-note{left:26px}.ms-atlas.mb-classic .mb-trace-note{right:auto;bottom:86px}.ms-atlas.mb-classic .caption{left:26px;top:28px}.ms-atlas.mb-classic .sheet-id{right:26px;top:32px}}',
      '@container (max-width:560px){.ms-atlas.mb-classic .field-head{gap:4px 6px;padding:4px 9px;min-height:64px;flex-wrap:wrap;align-content:center}.ms-atlas.mb-classic .identity{flex:none}.ms-atlas.mb-classic .identity strong{font-size:12px}.ms-atlas.mb-classic .identity svg{width:21px;height:21px}.ms-atlas.mb-classic .identity small,.ms-atlas.mb-classic .specimen{display:none}.ms-atlas.mb-classic .scope-nav{padding-left:4px;border:0;margin-right:0}.ms-atlas.mb-classic .head-tools{gap:4px;min-width:0;flex:1 1 100%;width:100%;flex-wrap:wrap;justify-content:flex-end}.ms-atlas.mb-classic .view-nav{display:flex;order:10;flex:1 0 100%;width:100%;min-width:0;margin-left:0;gap:4px;padding-top:4px;border-top:1px solid var(--mb-rim);overflow-x:auto;overflow-y:hidden;scrollbar-width:none;overscroll-behavior-x:contain}.ms-atlas.mb-classic .view-nav::-webkit-scrollbar{display:none}.ms-atlas.mb-classic .view-nav .m-nav-link{flex:1 1 0;min-width:72px;min-height:34px;padding:0 10px;font-size:11px}.ms-atlas.mb-classic .m-tool-btn:not(.mb-keep){display:none}.ms-atlas.mb-classic .m-tool-btn.mb-keep{padding-inline:6px;min-height:34px;font-size:11px;display:grid;position:relative;z-index:40}.ms-atlas.mb-classic .m-icon-btn.mb-keep{min-height:34px;display:grid;width:32px;padding:0;position:relative;z-index:41}.ms-atlas.mb-classic .m-skin-btn{display:grid;min-height:34px;padding:0 7px;font-size:11px;flex:0 0 auto}.ms-atlas.mb-classic .m-icon-btn.m-full-btn{display:none}.ms-atlas.mb-classic[data-ms-mode="flow"] .head-tools{flex-basis:100%;justify-content:flex-end}.ms-atlas.mb-classic .caption{top:24px;left:20px;max-width:48%;padding-left:10px;background:none}.ms-atlas.mb-classic .caption h1{font-size:29px;letter-spacing:.025em}.ms-atlas.mb-classic .caption p{font-size:9px;letter-spacing:0}.ms-atlas.mb-classic .tag{font-size:8px;letter-spacing:.04em;gap:5px}.ms-atlas.mb-classic .tag b{width:12px}.ms-atlas.mb-classic .sheet-id{display:none}.ms-atlas.mb-classic .readout{bottom:22px;left:18px;padding:6px 8px;gap:4px;font-size:10px;max-width:calc(100% - 36px)}.ms-atlas.mb-classic .readout strong{font-size:13px}.ms-atlas.mb-classic .scale{right:18px;bottom:22px}.ms-atlas.mb-classic .scale button{min-height:36px;width:32px}.ms-atlas.mb-classic .scale output{min-width:36px;font-size:10px;padding:0 2px}.ms-atlas.mb-classic .mb-trace-note{left:18px;right:18px;bottom:67px;width:max-content;max-width:calc(100% - 36px);font-size:10px;padding:5px 9px}.ms-atlas.mb-classic .field-foot{padding:0 10px;gap:6px;flex-wrap:wrap}.ms-atlas.mb-classic .field-foot>.kinds{display:none}.ms-atlas.mb-classic .field-foot>.hint{display:block;overflow:hidden;min-width:0;white-space:nowrap;text-overflow:ellipsis;flex:1 1 0;font-size:11px}.ms-atlas.mb-classic .foot-tools{margin-left:auto;gap:0;flex:none;flex-wrap:wrap;justify-content:flex-end}.ms-atlas.mb-classic .foot-sheets .m-sheet-btn{display:grid;padding-inline:7px;min-height:40px;font-size:11px}.ms-atlas.mb-classic .m-demo,.ms-atlas.mb-classic .m-more summary{font-size:11px;min-height:40px;padding-inline:7px}.ms-atlas.mb-classic .field-foot:has(.foot-tools){flex-wrap:wrap;align-content:center}.ms-atlas.mb-classic .foot-tools{flex-basis:0;flex-grow:1}.ms-atlas.mb-classic .field-foot:has(.foot-tools)>.hint{display:none}}',
    ].join('\n') + '\n';
    var NAV_CSS = '.ms-nav{display:inline-flex;align-items:center;justify-content:center;color:#9fabc9}' +
      '.ms-nav-on{color:#ffd479}'

const SURVEY_CSS=".mb-paper-root{--paper:#f5f4f0;--ink:#171816;--text:#323431;--mute:#626660;--rule:#bbbfba;--fine:#d8d9d3;--accent:#194dd6;--pale:#e6ebf8;--pad:3.38cqw;--u:clamp(.76px,min(.0625cqw,.114cqh),1.55px);--latin:Bahnschrift,'DIN Alternate',Arial,sans-serif;--cn:'Microsoft YaHei','PingFang SC','Noto Sans SC',sans-serif;--top:clamp(65px,9.22cqh,120px);--bottom:clamp(64px,9.78cqh,120px);--speed:1;--label:clamp(14px,1.34cqw,32px)}\n*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}\n.mb-paper-root{margin:0;width:100%;height:100%;overscroll-behavior:none;overflow:hidden}\n.mb-paper-root{background:var(--paper);color:var(--ink);font:clamp(14px,1.03cqw,21px)/1.48 var(--cn);-webkit-font-smoothing:antialiased;font-variant-numeric:tabular-nums}\nbutton,input,select{font:inherit;color:inherit;border:0;padding:0;border-radius:0;background:transparent}\nbutton,select,input[type=range]{cursor:pointer}button{display:inline-flex;align-items:center;justify-content:center;gap:.55em;white-space:nowrap;transition:color .14s,background-color .14s,border-color .14s;line-height:1.35;user-select:none;touch-action:manipulation}\nbutton:disabled{opacity:.36;cursor:default}button:focus-visible,input:focus-visible,select:focus-visible,[tabindex]:focus-visible{outline:2px solid var(--accent);outline-offset:3px}button.sel,.blue{color:var(--accent)}.mb-paper-root:not(.no-hover) button:hover:not(:disabled){color:var(--accent)}\ninput{min-width:0;accent-color:var(--accent)}input[type=range]{width:100%;height:22px;margin:0}input[type=search]{width:100%;font-size:16px;line-height:1.4}input[type=search]:focus{outline:none}\nsvg{display:block;overflow:visible}.i{width:1.3em;height:1.3em;flex:none;stroke:currentColor;fill:none;stroke-width:1.7;stroke-linejoin:round;stroke-linecap:round}\nh1,h2,h3,p{margin:0}b,strong,h1,h2,h3{font-weight:700}small,.small{color:var(--mute);font-size:clamp(12px,.81cqw,16px)}\n.en{font:700 clamp(10px,.68cqw,14px)/1.25 Arial,sans-serif;letter-spacing:.15em;text-transform:uppercase}.n{font-family:var(--latin);line-height:1.05;font-variant-numeric:tabular-nums}.muted{color:var(--mute)}\n.row,.split,.cluster{display:flex;align-items:center;gap:.8em}.split{justify-content:space-between}.cluster{flex-wrap:wrap;gap:.55em}.grow{flex:1;min-width:0}.bar{width:1px;height:1.24em;background:var(--rule);flex:none}.line{height:1px;background:var(--rule);margin:1.2em 0}.spacer{height:1.1em}.ellipsis{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}\n[hidden]{display:none!important}.icon{height:2.15em;min-width:2.15em;flex:none}.icon .i{width:1.42em;height:1.42em}.mini{font-size:.88em}.mini .i{width:1.08em;height:1.08em}\n.solid,.outline,.chip{padding:.59em 1em;border:1px solid var(--rule);font-size:.94em}.solid,.chip.on{background:var(--ink);border-color:var(--ink);color:var(--paper)}.mb-paper-root:not(.no-hover) .solid:hover:not(:disabled),.mb-paper-root:not(.no-hover) .chip.on:hover:not(:disabled){background:var(--accent);color:white;border-color:var(--accent)}.mb-paper-root:not(.no-hover) .outline:hover,.mb-paper-root:not(.no-hover) .chip:hover{border-color:var(--accent)}.chip{font-size:.87em;padding:.45em .73em}\n.grid2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.6em}.grain{position:absolute;inset:0;pointer-events:none;z-index:40;opacity:.033;mix-blend-mode:multiply}\n#app{position:relative;display:grid;grid-template-rows:var(--top) minmax(0,1fr) var(--bottom);width:100%;height:100%;height:100cqh;isolation:isolate;background:var(--paper)}\nheader,footer{margin:0 var(--pad);display:flex;align-items:center;position:relative;z-index:3;user-select:none;background:var(--paper)}header{border-bottom:1px solid var(--rule);justify-content:space-between}.brand{gap:calc(10 * var(--u));text-align:left;line-height:1.1;align-items:center}.brand svg{width:calc(42 * var(--u));height:calc(44 * var(--u))}.brand b{font-size:calc(21.6 * var(--u));letter-spacing:.04em;-webkit-text-stroke:.3px}.brand small{display:block;margin-top:.48em;letter-spacing:.17em;font:bold calc(9.2 * var(--u))/1 Arial;color:inherit}\nnav{display:flex;align-self:stretch;gap:2.1cqw;margin:0 auto 0 4.15cqw}nav button{padding:0 1.16cqw;font-size:clamp(14px,1.14cqw,24px);color:var(--text);position:relative;letter-spacing:.02em}nav button[aria-current=page]{color:var(--ink);font-weight:bold}nav button:after{content:'';position:absolute;bottom:-1px;left:0;right:0;height:calc(3.5 * var(--u));background:currentColor;transform:scaleX(0);transition:transform .24s}nav button[aria-current=page]:after{transform:none}nav button .i{width:1.23em;height:1.23em}\n.headtools{gap:2cqw;color:var(--text)}.headtools button{min-height:38px}.headtools kbd{font:14px/1.35 Consolas,monospace;border:1px solid var(--rule);border-radius:3px;width:1.5em;color:var(--mute);margin-left:.42em}.caret{width:.85em;height:.85em}\nmain{min-height:0;overflow:hidden;position:relative;isolation:isolate}#view{position:absolute;inset:0;overflow:hidden}#title{position:absolute;top:6.4%;left:var(--pad);z-index:3;pointer-events:none}h1{font-size:calc(50 * var(--u));line-height:1.12;letter-spacing:.028em;-webkit-text-stroke:calc(.9 * var(--u))}.sub{display:flex;gap:calc(15 * var(--u));align-items:center;margin-top:calc(11 * var(--u));font:900 calc(13 * var(--u))/1 'Arial Black',Arial;letter-spacing:.08em}.squares{display:flex;gap:calc(7 * var(--u))}.squares i{display:block;width:calc(9 * var(--u));height:calc(9 * var(--u));border:1.1px solid currentColor;transform:rotate(45deg)}.squares i:nth-child(2){transform:rotate(30deg)}.squares i:nth-child(3){transform:rotate(15deg)}.squares i:last-child{transform:none}\n#stats{display:flex;align-items:center;gap:.73em;margin-top:calc(22 * var(--u));font-size:clamp(12px,.91cqw,19px);color:var(--text);pointer-events:auto}#stats .n{font-size:1.32em;color:var(--ink);margin-right:.35em}#stats .bar{height:.95em}#stats button{font-size:.88em;color:var(--accent);border-bottom:1px solid}\n#viewtools{position:absolute;top:calc(8.5% - 18px);right:var(--pad);height:36px;z-index:4;gap:1.35cqw;color:var(--text)}#viewtools .icon{margin-right:-.45em}.badge{height:6px;width:6px;border-radius:50%;background:var(--accent)}\n#plane,.canvas,.over{position:absolute;inset:0;width:100%;height:100%}#plane{overflow:hidden;user-select:none}.canvas{touch-action:none;cursor:grab;outline-offset:-4px!important}.canvas:active{cursor:grabbing}.over{pointer-events:none}.over button{pointer-events:auto;position:absolute;transform:translate(-50%,-50%)}\n.hub{border:1.6px solid currentColor;border-radius:50%;width:calc(36 * var(--u));height:calc(36 * var(--u));background:var(--paper);box-shadow:0 0 0 calc(5 * var(--u)) var(--paper);font-size:calc(16.5 * var(--u))}.hub.empty{color:var(--mute);border-width:1px}.hub.focus{width:calc(58 * var(--u));height:calc(58 * var(--u));font-size:calc(26 * var(--u));border-width:2px;color:var(--accent)}.hub.focus:before{content:'';position:absolute;inset:-23%;border-radius:50%;background:repeating-conic-gradient(currentColor 0 1.6deg,transparent 1.6deg 7.5deg);mask:radial-gradient(closest-side,transparent 88%,black 90%);opacity:.67}.hub.lit,.mb-paper-root:not(.no-hover) .hub:hover{background:var(--accent);color:white!important;border-color:var(--accent)}.hub.lit:before,.mb-paper-root:not(.no-hover) .hub:hover:before{color:var(--accent)}\n.cap{display:flex;flex-direction:column;align-items:stretch;gap:.28em;font-size:var(--label);text-align:left;line-height:1.1;color:var(--ink)}.cap .en{font-size:max(9px,.50em);line-height:1.2;letter-spacing:.16em}.cap .numrow{display:flex;align-items:center;gap:.54em;letter-spacing:.02em}.cap .n{font-size:1.03em}.cap .bar{height:.72em;background:currentColor;opacity:.47}.cap.empty{color:var(--mute)}.cap.focus{color:var(--accent);font-size:calc(var(--label) * 1.24)}.cap.focus .en{font-size:max(10px,.435em)}.cap.lit{color:var(--accent)}.cap:after{content:'';position:absolute;inset:-8px}\n.legend,.dateStamp{position:absolute;bottom:5.2%;font-size:clamp(12px,.83cqw,16px);pointer-events:none}.legend{left:var(--pad);gap:2em;color:var(--mute)}.legend span{display:flex;align-items:center;gap:.65em}.legend i{width:10px;height:10px;display:inline-grid;place-items:center;border:1px solid;border-radius:50%}.legend .pin{width:7px;height:7px;border:0;background:var(--ink)}.legend .full:after{content:'';height:3px;width:3px;background:var(--ink);border-radius:50%}.dateStamp{right:var(--pad);font-size:calc(18 * var(--u));letter-spacing:.07em;gap:.39em}.dateStamp:before{content:'';display:block;width:4.5cqw;background:currentColor;height:1px;margin-right:1em}.dateStamp:after{content:'';width:.32em;height:.9em;background:currentColor}\n#floatLabel{position:absolute;bottom:3.9%;left:50%;transform:translateX(-50%);z-index:4;font-size:.85em;max-width:40%;background:var(--paper);color:var(--accent);padding:.45em .9em;border-bottom:1px solid currentColor}#floatLabel .ellipsis{max-width:32ch}\nfooter{border-top:1px solid var(--rule);justify-content:space-between}.kinds,.actions{display:flex;align-items:center;gap:1cqw}.kinds button{padding:.54em .87em;font-size:1em}.kinds .on{background:var(--ink);color:var(--paper)!important}.kinds .i{width:1.05em;height:1.05em}.actions{gap:3.2cqw}.actions button,.headtools button,#viewtools button{min-height:36px}#mid{position:absolute;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:1.02cqw}#mid .n{min-width:3.5em;font-size:1.06em;letter-spacing:.03em}#mid .bar{height:1em}\n.content{position:absolute;left:var(--pad);right:var(--pad);top:24%;bottom:5%;min-height:0}.section-title{font-size:clamp(18px,1.55cqw,30px);line-height:1.25;letter-spacing:.015em;overflow-wrap:anywhere}.sheet-head{border-top:2px solid var(--ink);padding:1em 0 .85em;flex:none}.sheet-head.split{gap:.8em}.sheet-head>.n{flex:none}.scroll{overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:var(--rule) transparent;min-height:0}.stack{display:flex;flex-direction:column;min-height:0;min-width:0}.tight{line-height:1.28}.entry{display:flex;width:100%;text-align:left;gap:.8em;border-top:1px solid var(--fine);padding:1em .15em;white-space:normal;justify-content:space-between;align-items:center}.entry .ttl{font-weight:600;line-height:1.45;display:block;overflow-wrap:anywhere}.entry small{display:block;margin-top:.42em;line-height:1.52}.entry.current,.mb-paper-root:not(.no-hover) .entry:hover{color:var(--accent);background:var(--pale)}.entry .i{width:1.1em;height:1.1em}.idx{font: .95em var(--latin);letter-spacing:.03em;min-width:3.25em}.section-tag{border-left:3px solid var(--accent);padding-left:.7em;line-height:1.3}.blank{margin:auto 0;padding:2em .2em;line-height:1.8;white-space:normal}.blank p{max-width:32em;color:var(--mute);font-size:.92em;margin:.6em 0 1.2em}.blank h3{overflow-wrap:anywhere}\n/* Timeline: a histogram and a two-level archive index. */\n#timeline{display:grid;grid-template-rows:clamp(74px,16cqh,195px) minmax(0,1fr);gap:3.2cqh}.hist{display:flex;align-items:stretch;gap:clamp(2px,.5cqw,10px);border-bottom:1px solid var(--rule);min-width:0;padding-bottom:1.6em}.hist button{display:flex;flex-direction:column;justify-content:flex-end;position:relative;flex:1;gap:0;height:100%;min-width:0}.hist i{width:min(64%,36px);background:currentColor;opacity:.36;min-height:2px;transition:height .25s}.hist .sel i,.mb-paper-root:not(.no-hover) .hist button:hover i{opacity:1}.hist .n{font-size:.82em;line-height:1.5}.hist small{position:absolute;top:100%;padding-top:.4em;font:clamp(10px,.78cqw,15px) var(--latin)}.hist .sel small{color:var(--accent)}.chron{display:grid;min-height:0;grid-template-columns:26% 1fr;gap:5cqw}.dates{border-top:2px solid;padding-top:.2em}.dates button{border-bottom:1px solid var(--fine);min-height:3.6em;justify-content:space-between;text-align:left;flex:none;padding:0 .9em}.dates button.sel{background:var(--ink);color:var(--paper)}.dates .n{font-size:1.28em}.dates .sel small{color:inherit}.entries .idx{font-size:1.12em}.entries .entry{padding:.92em .4em}.entries .entry .ttl{font-size:1.06em}.entries .kind{width:8%;min-width:2.5em;font-size:.84em;color:var(--mute)}\n/* Orbits stay separate from the instrumentation. */\n.side{position:absolute;right:var(--pad);width:27.7%;top:18%;bottom:6%;display:flex;flex-direction:column;min-height:0}.orbit-plane{width:65%!important;top:3%!important;bottom:12%!important;height:auto!important}.scale{position:absolute;left:var(--pad);width:58%;bottom:3.4%;display:flex;align-items:center;gap:1.3cqw}.scale button{font-size:.88em}.scale .ruler{flex:1;position:relative;min-width:4em;padding-top:.2em}.ruler input{display:block}.ruler .split{font:.81em var(--latin);margin-top:.1em}.scale .n{min-width:4.1em;font-size:1.25em;text-align:center;color:var(--accent)}.band{display:flex;justify-content:space-between;align-items:center;width:100%;border-bottom:1px solid var(--fine);min-height:3.65em;padding:.55em .25em;text-align:left;gap:.6em}.band .n{font-size:1.5em}.band small{margin-left:auto}.band .key{font: .76em var(--latin);letter-spacing:.05em;color:var(--mute);min-width:1.6em}.band.sel{border-color:var(--accent)}.band .i{width:1em}.side .note{font-size:.83em;line-height:1.8;color:var(--mute);margin-top:1em}.traceTop{border-bottom:1px solid var(--rule);padding-bottom:.8em;margin-bottom:.35em}.traceTop p{margin:.75em 0;overflow-wrap:anywhere}.traceTop .row{gap:.55em}.traceTop .solid{padding:.46em .7em;font-size:.86em}.traceTop select{font-size:.9em}.traceTop progress{height:3px;width:100%;display:block;margin-top:.7em;accent-color:var(--accent)}.traceList .entry{padding:.66em .38em;flex:none;font-size:.9em}.traceList .idx{min-width:1.5em}.traceList .entry small{margin:0;flex:none}.traceList .entry.current{border-left:2px solid var(--accent)}.traceList{flex:1}.traceBottom{border-top:1px solid var(--ink);padding-top:.7em;gap:.35em}.traceBottom button{font-size:.83em;min-height:2em}\n/* Nine-dimensional survey */\n.radar{position:absolute;top:3%;left:6%;width:53%;bottom:3%;min-height:0;display:grid;place-items:center}.radar svg{position:absolute;inset:0;max-height:100%;max-width:100%;width:100%;height:100%;overflow:visible}.radar .axis{cursor:pointer;outline:none}.mb-paper-root:not(.no-hover) .axis:hover text,.axis:focus-visible text,.axis.sel text{fill:var(--accent);text-decoration:underline}.radar text{font-family:var(--cn)}.radar text.n{font-family:var(--latin)}.moodSide{width:32%;top:20%}.score{font:calc(64 * var(--u))/1 var(--latin);letter-spacing:-.045em}.moodSide .hist{height:15cqh;min-height:82px;flex:none;margin:1.1em 0}.moodSide .entry{font-size:.9em;padding:.7em 0}\n#mid button[data-a^=\"period:\"]{min-height:36px;padding:0 .55em}\n/* Floating controls and the paper inspector */\n#menu{position:absolute;min-width:252px;max-width:calc(100cqw - 24px);max-height:88cqh;overflow:auto;z-index:12;border:1px solid var(--ink);padding:1.1em 1.2em;background:var(--paper);box-shadow:4px 4px 0 #17181619;font-size:clamp(14px,1cqw,19px)}#menu .group{margin-top:1em}#menu .group small{display:block;margin-bottom:.5em}#menu .chip{min-height:33px}#menu .cluster{gap:.4em}#menu .line{margin:1em 0}#menu .options{display:grid;grid-template-columns:repeat(3,auto);gap:.4em}.check{display:flex;align-items:center;gap:8px;margin:.75em 0}.check input{width:16px;height:16px}\n#layer{position:absolute;inset:0;z-index:10;background:rgb(36 38 33 / calc(.11 * var(--wash,1)))}#layer.detail{background:color-mix(in srgb,var(--paper) calc(23% * var(--wash,1)),transparent)}#connector{pointer-events:none;position:absolute;inset:0;width:100%;height:100%}#connector path{stroke:var(--accent);stroke-width:1.5;fill:none;stroke-dasharray:1;animation:draw .27s ease-out both}#sheet{position:absolute;top:max(12px,5cqh);bottom:max(12px,5cqh);right:2.5cqw;width:clamp(398px,33cqw,640px);max-width:95cqw;background:var(--paper);border:1px solid var(--ink);padding:clamp(19px,1.8cqw,36px);box-shadow:5px 5px 0 #17181615;display:flex;flex-direction:column;outline:none;font-size:clamp(14px,1cqw,19px)}#sheet.left{right:auto;left:2.5cqw}.shHead{flex:none;margin-bottom:1.4em}.shHead h2{margin-top:.22em;font-size:1.75em;line-height:1.25;overflow-wrap:anywhere}.shHead .icon{align-self:flex-start}.shHead .en{color:var(--mute)}#body{min-height:0;flex:1;display:flex;flex-direction:column}#body .scroll.grow{flex:1}.accentLine{padding-top:.85em;border-top:2px solid var(--ink)}.desc{line-height:1.85;color:var(--text);overflow-wrap:anywhere}.detailTitle{font-size:1.48em;line-height:1.5;margin:.6em 0;overflow-wrap:anywhere}.specs{margin-top:1.3em}.specs>div{padding:.58em 0;border-top:1px solid var(--fine);display:flex;justify-content:space-between;gap:1em}.specs b{font-weight:500;overflow-wrap:anywhere}.tags span{font-size:.85em;color:var(--mute)}.shFoot{border-top:1px solid var(--rule);padding-top:1em;margin-top:.6em}.field{display:flex;align-items:center;gap:10px;padding:.65em 0;border-bottom:2px solid var(--ink);margin-bottom:1em;flex:none}.field:focus-within{border-color:var(--accent)}.field .solid{font-size:.88em}.field .i{width:1.1em}.searchSummary{margin:.8em 0;flex:none}.dataNums{display:grid;grid-template-columns:1fr 1fr;gap:1em;margin:1.45em 0}.dataNums .n{font-size:2.25em;display:block}.dataNums small{display:block;margin:.35em 0}.keyline{font-size:.91em;line-height:1.85;margin:.62em 0}.keyline kbd{border:1px solid var(--rule);padding:.14em .38em;min-width:2.3em;display:inline-block;text-align:center;font: .95em var(--latin)}\n#tip,#toast{z-index:8;position:absolute;pointer-events:none;background:var(--ink);color:var(--paper);font-size:14px;max-width:min(325px,90cqw);padding:.84em 1em;line-height:1.55}#tip small{display:block;color:#d1d3cf;margin-bottom:.32em}#toast{z-index:20;bottom:calc(var(--bottom) + 1.2em);left:50%;transform:translateX(-50%);width:max-content;max-width:86cqw}#wipe{position:absolute;inset:var(--top) 0 var(--bottom);background:var(--ink);pointer-events:none;transform:scaleY(0);z-index:5}\n@keyframes draw{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}@keyframes enter{from{opacity:0;transform:translateY(7px)}to{opacity:1;transform:translateY(0)}}@keyframes sheet{from{clip-path:inset(0 0 100% 0)}to{clip-path:inset(0)}}@keyframes sweep{from{transform:scaleY(0);transform-origin:50% 0}38%{transform:scaleY(1);transform-origin:50% 0}39%{transform:scaleY(1);transform-origin:50% 100%}to{transform:scaleY(0);transform-origin:50% 100%}}\n.arrive{animation:enter calc(.36s * var(--speed)) both}.unfold{animation:sheet calc(.32s * var(--speed)) cubic-bezier(.22,.65,.25,1) both}.detail .unfold{animation-delay:calc(.12s * var(--speed))}.sweep{animation:sweep calc(.38s * var(--speed)) cubic-bezier(.65,.05,.18,1) both}.mb-paper-root.still *,.mb-paper-root.still *:after,.mb-paper-root.still *:before{animation:none!important;transition:none!important}.mb-paper-root.immersive header,.mb-paper-root.immersive footer{margin:0 12px}.mb-paper-root.immersive #app{--pad:12px;--top:57px;--bottom:57px}\n@container (max-width:1120px){.kinds,.actions{gap:.75cqw}.kinds button{padding:.48em .76em}.headtools{gap:1.5cqw}nav{gap:1.55cqw;margin-left:3cqw}.actions button{gap:.4em}.actions{gap:1.8cqw}.side{width:30%}.moodSide{width:33%}.side .note{line-height:1.55}.side .band{min-height:3.35em}.traceBottom{flex-wrap:wrap}.traceTop .row{gap:.24em}.scale{gap:1cqw}#mid{gap:.58cqw}.sub{font-size:11px}}\n@container (max-width:960px){.actions .i{display:none}.headtools kbd{display:none}.kinds{gap:.32em}.kinds button{padding:.46em .54em}.headtools .classic span{display:none}.actions{gap:1.22cqw}.brand b{font-size:16px}.brand small{font-size:7.2px}.headtools .bar{display:none}.traceTop .solid{padding:.44em}.traceTop .row{flex-wrap:wrap}}\n@container (max-width:840px) or (max-aspect-ratio:11/10){\n.mb-paper-root{--top:100px;--bottom:99px;--pad:4.4cqw;--u:.72px;--label:clamp(13px,2.8cqw,17px)}.mb-paper-root{font-size:14px}header{align-items:flex-start;flex-wrap:wrap;align-content:space-between}nav{order:3;width:100%;margin:0;justify-content:space-between;gap:0;height:45px}nav button{font-size:14px;padding:0 .3em;gap:.38em}.brand,.headtools{height:54px}.headtools{gap:3cqw}.headtools .classic span{display:block}.headtools kbd,.headtools .bar{display:none}.brand svg{height:32px;width:31px}.brand b{font-size:16px}.brand small{font-size:7px}\n#title{top:16px}h1{font-size:28px;letter-spacing:.03em}.sub{font-size:9px;margin-top:6px;letter-spacing:.06em;gap:9px}.squares{gap:5px}.squares i{width:6px;height:6px}#stats{margin-top:10px;font-size:12px;gap:.5em}#viewtools{top:13px;gap:2.7cqw}.legend{bottom:2%;font-size:10px;gap:1em}.legend span{gap:4px}.legend i{width:8px;height:8px}.dateStamp{font-size:11px;bottom:2%}.dateStamp:before{display:none}#floatLabel{bottom:1.1%;max-width:75%;font-size:13px;box-shadow:0 0 0 6px var(--paper)}.hub{width:27px;height:27px;font-size:12.6px}.hub.focus{width:37px;height:37px;font-size:17.5px}.cap .numrow{gap:.32em}.cap{gap:.25em}.cap .en{font-size:8px;letter-spacing:.1em}.cap.focus .en{font-size:9px}.cap:after{inset:-6px}\nfooter{display:grid;grid-template-rows:1fr 1fr;grid-template-columns:1fr auto;align-items:center}#mid{position:static;transform:none;justify-content:flex-start;gap:clamp(6px,1.6cqw,13px)}#mid .icon{min-width:2em}#mid button[data-a^=\"period:\"]{min-width:48px;min-height:40px;padding:0 .47em}.kinds{grid-column:1/-1;justify-content:space-between;gap:1cqw}.kinds button{padding:.52em 1.4cqw}.actions{gap:3cqw}.actions .i{display:block}.actions button{gap:.32em}.actions button span{font-size:13px}.actions button{min-width:30px}\n.content{top:103px;bottom:3%}.chron{grid-template-columns:1fr;grid-template-rows:auto minmax(0,1fr);gap:8px}.dates{display:flex;flex-direction:row!important;gap:5px;border:0;overflow-x:auto;padding:0}.dates button{font-size:12px;min-height:0;padding:.54em .7em}.dates .n{font-size:1.05em}.dates small{font-size:11px}.entries .sheet-head{padding:.65em 0}.entries .idx{font-size:.9em}.entries .entry{gap:.6em;padding:.8em 0;font-size:.94em}.entries .kind{display:none}#timeline{gap:1.6cqh;grid-template-rows:min(14cqh,104px) minmax(0,1fr)}.hist{gap:3px}.hist .n{font-size:10px}.hist small{font-size:9px}.hist i{width:72%}\n#view.long{overflow-y:auto;overscroll-behavior:contain;clip-path:inset(90px 0 0);-webkit-clip-path:inset(90px 0 0)}.orbit-plane{width:100%!important;top:84px!important;bottom:auto!important;height:clamp(245px,calc(47cqh - 66px),495px)!important}.side{position:relative;top:auto;right:auto;width:auto;margin:calc(143px + clamp(245px,47cqh - 66px,495px)) var(--pad) 22px;bottom:auto}.side .scroll{overflow:visible}.side .band{min-height:3.2em}.scale{top:calc(80px + clamp(245px,47cqh - 66px,495px));left:var(--pad);bottom:auto;width:calc(100% - var(--pad)*2);gap:2.6cqw;height:51px}.scale .ruler{min-width:90px}.scale .n{min-width:3.5em}.sheet-head{padding:.72em 0}.traceList{max-height:none;overflow:visible!important}.traceTop .row{gap:1em}.traceBottom{justify-content:space-between}.radar{position:absolute;top:94px;left:0;width:100%;height:clamp(235px,44cqh,470px);bottom:auto}.moodSide{margin-top:calc(105px + clamp(235px,44cqh,470px))}.moodSide .hist{height:110px}.score{font-size:38px}\n#sheet,#sheet.left{top:auto;bottom:0;left:0;right:0;max-width:none;width:100%;height:min(83cqh,740px);border-width:2px 0 0;padding:18px var(--pad) max(20px,env(safe-area-inset-bottom))}.shHead{margin-bottom:1em}.shHead h2{font-size:1.55em}.detailTitle{font-size:1.35em}#connector{display:none}#layer.detail,#layer{background:rgb(21 22 24 / calc(.212 * var(--wash,1)))}.mb-paper-root.immersive #app{--top:100px;--bottom:99px}\n}\n@container (max-width:590px){.actions{gap:2.7cqw}.actions button span{display:none}.actions .i{height:1.42em;width:1.42em}.kinds button{font-size:13px}.headtools{gap:2.3cqw}.headtools .classic span{display:none}.brand{gap:6px}.headtools button{font-size:13px}.headtools .icon{margin:0}#mid{gap:.3cqw}#mid .n{min-width:3em}.actions button{min-width:29px}.dates button{gap:5px}#stats{font-size:11px}.orbitHelp{display:none}.traceTop .row{gap:.57em}}\n@container (max-width:370px){nav button .i,.headtools .search span,.legend span:last-child{display:none}#viewtools{gap:6px}.cap{font-size:12px}#mid .icon{min-width:25px}.kinds button{padding:.4em .65em}.actions{gap:.4em}.kinds .i{display:none}}\n@container (max-height:600px) and (min-aspect-ratio:11/10){.mb-paper-root{--top:51px;--bottom:49px;--u:.62px;--label:14px}header{align-items:center;flex-wrap:nowrap}nav{order:0;width:auto;margin:0 auto 0 2.2cqw;height:100%;gap:1cqw}nav button{font-size:13px}nav button .i,.headtools .search span,.headtools .classic span{display:none}.brand,.headtools{height:100%}.headtools{gap:1cqw}.actions button span{display:none}.actions .i{display:block}footer{display:flex}.kinds button{font-size:12px}.legend,.dateStamp{bottom:2%}.content{top:25%}#title{top:5%}h1{font-size:26px}#stats{margin-top:6px}#viewtools{top:4%}.side{overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin}.side>*{flex-shrink:0}.side>.scroll,.side>.scroll.grow,.side .traceList{flex:none;min-height:0;max-height:none;overflow:visible}.sheet-head{padding:.5em 0}.band{font-size:13px}.scale{bottom:1%}#mid{position:static;transform:none}.sub{font-size:9px;margin-top:5px}.headtools .i{width:18px}#app{min-height:0}}\n/* 纸上双线 · 点线引入 / helix-outline\n   Scoped to .ink-*; the original controls, geometry and stacking stay in place. */\n.mb-paper-root{--ink-trace-ease:cubic-bezier(.27,.1,.22,1)}\n/* Retire the former black mask and connector drawing animation, not its geometry. */\n.mb-paper-root #wipe{display:none!important;animation:none!important;transform:none!important}\n.mb-paper-root #connector path{animation:none!important}\n.mb-paper-root #connector rect{opacity:.68}\n/* Native content settles from paper; opacity only, never transforms the controls. */\n.mb-paper-root.ink-motion #title.arrive,.mb-paper-root.ink-motion #view.arrive,.mb-paper-root.ink-motion #sheet.unfold,\n.mb-paper-root.ink-motion #wipe.sweep{animation:none!important}\n.mb-paper-root:not(.still) #app.ink-survey{animation:ink-survey calc(.44s * var(--speed)) var(--ink-trace-ease) both}\n.mb-paper-root:not(.still) #view.ink-view{animation:ink-view calc(.46s * var(--speed)) var(--ink-trace-ease) both}\n.mb-paper-root:not(.still) #title.ink-heading{animation:ink-heading calc(.44s * var(--speed)) var(--ink-trace-ease) both}\n.mb-paper-root:not(.still) :is(#sheet,#menu).ink-arriving{animation:ink-legible calc(.53s * var(--speed)) ease-out both}\n@keyframes ink-heading{0%,30%{opacity:.08}to{opacity:1}}\n@keyframes ink-view{0%,32%{opacity:.11}to{opacity:1}}\n@keyframes ink-survey{from{opacity:.32}to{opacity:1}}\n@keyframes ink-legible{0%,32%{opacity:0}47%{opacity:.2}to{opacity:1}}\n#layer.ink-focused{animation:ink-wash .26s ease-out both}\n@keyframes ink-wash{from{background-color:transparent}}\n#layer.ink-moving:not(.ink-arrived) #connector rect{opacity:0}\n.ink-plate svg.ink-layer{display:block;position:absolute;left:0;top:0;width:100%;height:100%;overflow:visible;pointer-events:none;isolation:isolate}\nsvg.ink-layer path{fill:none;stroke:var(--accent);stroke-width:1.18;stroke-linecap:round;stroke-linejoin:round;stroke-dasharray:none;vector-effect:non-scaling-stroke}\nsvg.ink-layer .ink-route{stroke-width:1.4}\nsvg.ink-layer .ink-edge{stroke-width:1.18;opacity:.92}\nsvg.ink-layer .ink-echo{stroke-width:1.04;opacity:.76}\nsvg.ink-layer .ink-tip-halo{fill:var(--paper);stroke:var(--accent);stroke-opacity:.32;stroke-width:1}\nsvg.ink-layer .ink-tip{fill:var(--accent)}\nsvg.ink-layer .ink-dot{fill:var(--accent)}\nsvg.ink-layer .ink-ring{fill:var(--paper);fill-opacity:.77;stroke:var(--accent);stroke-width:1;vector-effect:non-scaling-stroke}\nsvg.ink-layer .ink-reg{fill:none;stroke:var(--accent);stroke-width:1.15;stroke-linecap:butt;stroke-linejoin:miter}\n.ink-plate{position:absolute;inset:0;z-index:16;overflow:hidden;pointer-events:none;isolation:isolate}\n.ink-plate.ink-behind{z-index:6}\n@media(prefers-reduced-motion:reduce){#app.ink-survey,#view.ink-view,#title.ink-heading,#sheet.ink-arriving{animation:none!important}}\n.hub.focus:before{transform:rotate(var(--turn,0rad))}.cap{isolation:isolate}.cap:before{position:absolute;content:\"\";inset:-1px -3px;z-index:-1;background:var(--paper);opacity:.9;pointer-events:none}\n/* Both appearance surfaces use the same controls and tab order. */\n#menu:has(.look-set){width:min(21.8em,calc(100cqw - 24px));scrollbar-width:thin;overscroll-behavior:contain}\n.look-set .group{margin:1.18em 0 0}\n.look-set .group>small{display:block;margin-bottom:.48em}\n.look-set .group>.cluster,.look-set .entrances{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:.43em}\n.look-set button.chip{min-height:34px;padding:.5em .42em;font-size:.92em;gap:.6em}\n.look-set .entrances{grid-template-columns:repeat(2,minmax(0,1fr))}\n.look-set .entrances .chip{min-height:39px;justify-content:flex-start;padding-inline:.88em}\n.look-set .chip svg{flex:none;width:1.34em;height:1.34em;stroke-width:1.3;stroke:currentColor;fill:none}\n.look-set .chip:not(.on) svg{color:var(--accent)}\n.look-set .entrance-title{margin-bottom:.44em;min-height:2.05em}\n#menu .look-set .entrance-title small{margin:0}\n.entrance-title button{font-size:.88em;height:2.1em;color:var(--accent);gap:.28em}\n.entrance-title button svg{width:1.08em;height:1.08em}\n.look-set .toggles{border-top:1px solid var(--fine);margin-top:1.22em;padding-top:.95em;display:flex;justify-content:space-between;flex-wrap:wrap;gap:.55em}\n.look-set .check{margin:0;font-size:.88em;gap:.36em;cursor:pointer;min-height:24px}\n.look-set .check input{margin:0;width:1.15em;height:1.15em}\n.look-set .reduce-note{margin-top:.7em}\n@media(prefers-reduced-motion:no-preference){.look-set .reduce-note{display:none!important}}\n#body .look-set{padding:0 4px 4px}\n#body .look-set .group>.cluster{gap:.43em}\n.legend i.sample{width:6px;height:6px;border:0;background:var(--ink)}\n.legend i.sample.recent{background:var(--accent)}\n.legend span:last-child{display:flex}\n@container (max-width:350px){.legend{gap:.7em}.legend span{gap:3px}}\n@container (max-width:1100px){main:has(#floatLabel:not([hidden])) .legend,main:has(#floatLabel:not([hidden])) .dateStamp{visibility:hidden}}\n.legend .pin{width:11px;height:11px;border:1.5px solid #1558e8;background:radial-gradient(#1558e8 36%,transparent 41%)}\n@container (max-width:420px){.look-set .chip{min-height:38px}.look-set .entrances .chip{min-height:42px}}\n@container (max-height:750px){#menu:has(.look-set){max-height:calc(100cqh - 16px)}#menu .look-set .group{margin-top:.76em}#menu .look-set .toggles{margin-top:.86em;padding-top:.65em}}\n@container (max-height:600px){#menu:has(.look-set){max-height:calc(100cqh - 16px);padding-block:.68em}#menu .look-set .group{margin-top:.65em}#menu .look-set .toggles,#menu:has(.look-set) .line{margin-top:.72em}#menu .look-set .toggles{padding-top:.58em}}\n/* Graph motion and the one-shot sheet entrance are independent clocks. */\n@media(prefers-reduced-motion:no-preference){body #sheet.ink-arriving{animation:ink-legible .53s ease-out both!important}}\n@media(prefers-reduced-motion:reduce){.look-set .reduce-note{display:block}}\n\n@container (min-width:500px) and (max-width:840px) and (max-height:600px) and (min-aspect-ratio:11/10){\n #view.long:has(.orbit-plane){overflow:hidden;clip-path:none;-webkit-clip-path:none}\n #view.long .orbit-plane{width:64.4%!important;top:2%!important;bottom:14%!important;height:auto!important}\n .orbit-plane~.side{position:absolute;margin:0;top:14%;bottom:3%;right:var(--pad);width:30%;overflow-y:auto;font-size:12px;scrollbar-gutter:stable}\n .orbit-plane~.side .sheet-head{padding:.44em 0}.orbit-plane~.side .sheet-head .n{font-size:11px}\n .orbit-plane~.side .section-title{font-size:1.52em}.orbit-plane~.side .band{font-size:12px;min-height:3.08em;gap:.42em}\n .orbit-plane~.side .band small{font-size:10px}.orbit-plane~.side .note{font-size:10.5px;line-height:1.55}\n .orbit-plane~.side .traceTop .row{gap:.4em}.orbit-plane~.side .traceBottom{gap:.4em}\n .orbit-plane~.scale{top:auto;bottom:1%;left:var(--pad);width:57.5%;height:44px;gap:1cqw;font-size:12px}\n .orbit-plane~.scale .ruler{min-width:76px}.orbit-plane~.scale .ruler input{height:17px}\n #app:has(.orbit-plane){--pad:3.1cqw}#app:has(.orbit-plane) .brand{gap:6px}\n #app:has(.orbit-plane) .brand svg{width:25px;height:27px}#app:has(.orbit-plane) .brand b{font-size:14px}\n #app:has(.orbit-plane) .brand small{font-size:6px}#app:has(.orbit-plane) #title h1{font-size:24px}\n #app:has(.orbit-plane) .kinds,#app:has(.orbit-plane) .actions{gap:.7cqw}\n #app:has(.orbit-plane) .kinds button{padding:.46em .68em}#app:has(.orbit-plane) #mid{gap:.46cqw}\n #app:has(.orbit-plane) #stats{font-size:11px}#app:has(.orbit-plane) #viewtools{font-size:12px;gap:1.2cqw;top:1%}\n}\n/* Keep the orbit legible beneath its own inspector. Other sheets are untouched. */\n#layer.orbit-focus.detail{background:color-mix(in srgb,var(--paper) calc(6% * var(--wash,1)),transparent)}\n#layer.orbit-focus #connector path{stroke-width:1;opacity:.54}\n#layer.orbit-focus #connector circle{display:none}\n#layer.orbit-focus .shHead .en{color:var(--text)}\n#layer.orbit-focus #sheet{width:33cqw;right:1.65cqw;left:auto;top:var(--orbit-top);bottom:var(--orbit-bottom);height:auto}\n.mb-paper-root:has(#layer.orbit-focus:not([hidden])) :is(.orbit-plane~.side,.orbit-plane~.scale~.side){visibility:hidden}\n.mb-paper-root:has(#layer.orbit-focus:not([hidden]):not(.compact)) #viewtools,\n.mb-paper-root:has(#layer.orbit-focus.compact:not([hidden])) .orbit-plane~.scale{visibility:hidden}\n#layer.orbit-focus .shHead .en{font-variant-numeric:tabular-nums}\n@container (max-width:1000px) and (min-aspect-ratio:11/10){\n #layer.orbit-focus #sheet{width:33.6cqw;right:1cqw;max-width:none;padding:clamp(10px,1.6cqw,15px);font-size:13px;border:1px solid var(--ink)}\n #layer.orbit-focus .shHead{margin-bottom:.7em}\n #layer.orbit-focus .detailTitle{font-size:1.25em}\n #layer.orbit-focus .shFoot{margin-top:.65em}\n}\n#layer.orbit-focus.compact #sheet{top:max(43cqh,var(--orbit-canvas-end));bottom:0;left:0;right:0;width:100%;height:auto;padding:12px var(--pad) max(12px,env(safe-area-inset-bottom));border-width:2px 0 0}\n#layer.orbit-focus.compact .shHead{margin-bottom:.5em}\n#layer.orbit-focus.compact .shHead h2{font-size:1.28em}\n#layer.orbit-focus.compact .detailTitle{font-size:1.17em}\n#layer.orbit-focus.compact .shFoot{margin-top:.38em;padding-top:.4em}\n#layer.orbit-focus.compact .shFoot .icon{min-height:32px}\n@container (max-height:640px) and (max-aspect-ratio:11/10){\n #view.long:has(.orbit-plane){--sky:clamp(136px,100cqh - 364px,245px)}\n #view.long .orbit-plane{height:var(--sky)!important}\n .orbit-plane~.scale{top:calc(80px + var(--sky))}\n .orbit-plane~.side{margin-top:calc(143px + var(--sky))}\n #layer.orbit-focus.compact #sheet{padding-block:5px max(5px,env(safe-area-inset-bottom))}\n #layer.orbit-focus.compact .shHead{margin:0}\n #layer.orbit-focus.compact .shHead h2{display:none}\n #layer.orbit-focus.compact .shFoot{margin-top:2px;padding:0}\n}\n@container (max-height:480px) and (min-aspect-ratio:11/10){\n #layer.orbit-focus:not(.compact) .shHead{margin-bottom:.35em}\n #layer.orbit-focus:not(.compact) .shHead h2{font-size:1.3em}\n #layer.orbit-focus:not(.compact) .shFoot{margin-top:.35em;padding-top:.25em}\n #layer.orbit-focus:not(.compact) .detailTitle{font-size:1.14em;text-wrap:balance}\n}\n.mb-paper-root{position:absolute;inset:0;isolation:isolate;contain:layout paint;outline:none;color-scheme:light;text-align:left;letter-spacing:normal;user-select:text}\n#app header .brand.switchable small{display:flex;gap:.4em;align-items:center;white-space:nowrap;color:var(--accent);font:600 clamp(10px,.73cqw,14px)/1.25 var(--cn);margin-top:.26em;letter-spacing:.01em}\n.switchable small span{min-width:0;overflow:hidden;text-overflow:ellipsis}\n.switchable small i{flex:none;font:700 1.2em/1 Arial,sans-serif}\n.switchable:focus-visible,.switchable:hover{color:var(--accent)}\n.detailTitle+.desc{white-space:pre-wrap;word-break:break-word}\n.tags span,.entry small,#tip,.brand{overflow-wrap:anywhere}\n.entry .grow,.traceTop .ellipsis{min-width:0}\n.shHead .en{letter-spacing:.1em}\n.hist button:disabled>i{min-height:0}\n.mb-paper-root select option{background:var(--paper);color:var(--ink)}\n.mb-paper-root .sheet-head>div{min-width:0}\n.mb-paper-root .blank{max-width:38em}\n.mb-paper-root .switchable small{max-width:10em}\n@container (max-width:490px){.mb-paper-root .switchable small{max-width:8em}.mb-paper-root #menu{min-width:min(252px,93cqw)}}\n";
const SURVEY_MARKUP="<div id=\"app\">\n <header>\n  <button data-a=\"home\" class=\"brand\" title=\"返回记忆图谱并复位视角\"><svg viewBox=\"0 0 44 44\" fill=\"currentColor\" aria-hidden=\"true\"><path d=\"M2 40 14 9h9L11 40Zm13 0L29 2l13 38H32l-4-13-4 13ZM8 7l4-4 4 4-4 4Z\"/><path stroke=\"var(--paper)\" stroke-width=\"3\" d=\"M0 32 44 13\"/><path stroke=\"currentColor\" stroke-width=\"1.5\" d=\"M0 34 44 15\"/></svg><span><b>记忆测绘</b><small>CARTOGRAPHY</small></span></button>\n  <nav aria-label=\"主视图\"></nav>\n  <div class=\"row headtools\"><button class=\"search\" data-a=\"search\" aria-label=\"检索记忆\" title=\"检索记忆（/）\"><i data-icon=\"search\"></i><span>检索记忆</span><kbd>/</kbd></button><i class=\"bar\"></i><button class=\"classic\" data-a=\"look\" aria-label=\"经典 · 外观与动效\" title=\"经典 · 外观与动效\"><i data-icon=\"layers\"></i><span>经典</span><i data-icon=\"down\"></i></button><button class=\"icon\" data-a=\"full\" aria-label=\"全屏\" title=\"全屏\"><i data-icon=\"expand\"></i></button></div>\n </header>\n <main><div id=\"view\"></div><div id=\"title\"><h1></h1><div class=\"sub\"><span></span><div class=\"squares\"><i></i><i></i><i></i><i></i></div></div><div id=\"stats\"></div></div><div id=\"viewtools\" class=\"row\"></div><button id=\"floatLabel\" data-a=\"picked\" hidden></button></main>\n <footer><div class=\"kinds\" aria-label=\"记录类型\"></div><div id=\"mid\"></div><div class=\"actions\"></div></footer>\n</div>\n<div id=\"wipe\"></div><div class=\"grain\" aria-hidden=\"true\"></div><div id=\"tip\" hidden></div><div id=\"menu\" hidden></div>\n<div id=\"layer\" hidden><svg id=\"connector\" aria-hidden=\"true\"></svg><section id=\"sheet\" role=\"dialog\" aria-modal=\"true\" aria-labelledby=\"panelTitle\" tabindex=\"-1\"><div class=\"shHead split\"></div><div id=\"body\"></div></section></div>\n<div id=\"toast\" hidden role=\"status\" aria-live=\"polite\"></div>";
// One keyed component. A transition destroys the old document, request controller and
// drawing clock before starting the next fetch. Never reuse two identities' rows.
const atlasWords = {
  failTitle:['失败总结','Failure review'],failTotal:['失败与踩坑次数','Incidents'],failUnique:['问题种类','Issues'],
  failRepeat:['重复踩坑次数','Repeat incidents'],failResolved:['已验证的问题','Verified issues'],failCancel:['主动取消（不计入失败）','Cancelled by user (excluded)'],
  failTool:['工具','Tool'],failTurn:['回合与模型','Turn / model'],failMemory:['记忆维护','Maintenance'],failPitfall:['手动踩坑','Manual'],
  failAll:['全部','All'],failOpen:['待复盘','Open'],failAgain:['反复出现','Repeated'],failVerified:['已验证','Verified'],failRecurred:['再次出现，待复核','Recurred · recheck'],
  failScope:['仅统计当前身份的可见记录，不受图谱筛选影响。同工作区、工具和错误码归为一类，未必同因。','Visible incidents in this identity, independent of map filters. Groups share a workspace, operation and code, not necessarily a cause.'],
  failNone:['还没有失败记录','No incidents yet'],failEmpty:['工具报错、异常回合和维护失败会在这里汇总。','Tool errors, failed turns and maintenance failures appear here.'],
  failNotFound:['这个条件下没有记录','No matching incidents'],failFind:['工具名、错误码、复盘内容','Operation, code or review'],failSearch:['查找','Search'],
  failReset:['清除条件','Reset filters'],failLast:['最近发生','Last seen'],failFirst:['首次发生','First seen'],failCount:['发生次数','Occurrences'],
  failWhen:['触发条件与现象','Trigger and symptom'],failExclude:['已排除项','Ruled out'],failFix:['修复办法','Fix'],failProof:['验证证据','Verification evidence'],failAvoid:['下次怎么避免','Prevention'],failVersion:['适用版本','Applicable version'],
  failSuccess:['同轮后续调用成功，不代表这个问题已修复。','A later call succeeded in the same turn. That does not verify this fix.'],
  failSource:['发生记录（最近 20 次）','Occurrences (latest 20)'],failRound:['轮次','Turn'],failEvent:['事件','Event'],failView:['查看关联记忆','View linked memory'],
  failReload:['刷新统计','Reload'],failAdd:['补记踩坑','Log a pitfall'],failName:['简短描述一次踩坑','Describe a pitfall'],failSaved:['已保存','Saved'],
  failSave:['保存复盘草稿','Save draft'],failVerify:['确认已验证','Confirm verified'],failWithdraw:['撤回这一类','Withdraw group'],failConfirm:['确认撤回','Confirm withdrawal'],
  failDeleteHelp:['从总结中撤回这组可见记录和复盘，保留对话原件。','Remove these visible incidents and the review from this summary. Keep original conversations.'],
  failReturn:['返回','Back'],failHint:['只记必要信息，别贴原始日志、账号或密钥。确认验证需填写修复办法和证据。','Keep it brief. Omit logs, accounts and secrets. Verification requires a fix and evidence.'],
  failOldFix:['以下是上次的复盘，请重新验证后再采用。','This is the previous review. Recheck it before use.'],
  failNewProof:['问题再次出现，请填入这次复测的新证据。','This issue returned. Enter new evidence from the latest retest.'],
  failSum:['累计','Total'],failAsOf:['读取于','As of'],failRefreshHint:['打开刷新','Open to refresh'],
  failReenter:['若 QQ 绑定已变更，请关闭面板，重新进入图谱。','If the QQ binding changed, close this sheet and reopen the atlas.'],
  failRead:['读取失败，统计暂不可用。','Could not load incident counts.'],failWrite:['保存结果未确认，请刷新核对。','Save not confirmed. Reload to check.'],
  failConflict:['记录已变化，请刷新后再操作。','The record changed. Reload before continuing.'],failInvalid:['检查填写内容和长度。','Check the fields and their lengths.'],
  failDiscard:['放弃草稿并刷新','Discard draft and reload'],
  failInvalidated:['当前视图已失效，旧内容已清空。重试只会读取最新列表。','This view expired. Old content was cleared. Retry only reads the latest list.'],
  failUnconfirmed:['保存结果未确认。重试只读取列表，请先核对记录。','Save not confirmed. Retry only reloads the list. Check the record before saving again.'],
  failRetry:['重试读取','Retry loading'],failRetryError:['暂时读不到当前视图。可再次重试，或关闭面板重新进入图谱。','This view is unavailable. Retry or close the panel to reopen the atlas.'],
  failNeed:['请填写修复办法和本次验证证据，复发后需提供新的复测结果。','Enter a fix and current evidence. A recurrence requires fresh results.'],failNew:['保存这次踩坑','Save incident'],
  failPrev:['上一页','Previous page'],failNext:['下一页','Next page'],failLoad:['正在读取失败记录…','Loading incidents…'],failSaving:['正在保存…','Saving…'],
  failGroup:['问题编号','Issue ID'],failEdit:['编辑复盘','Edit review'],failDetails:['问题详情','Issue details'],failPending:['暂无验证过的解决办法','No verified fix yet'],
  failDraft:['待验证草稿','Unverified draft'],failGone:['记录已变化或已撤回，请刷新列表。','Record changed or withdrawn. Reload the list.'],
  failReopen:['保存为待复核','Reopen as draft'],failRemoved:['已从总结撤回，对话原件保留。','Withdrawn from the review. Conversations retained.'],
  failHow:['出错时留一条记录，问题解决后补上修复和证据。','Log the issue first, then add the fix and evidence.'],
  driveIntro:['日均仅供回顾，联动取更新时的即时值。','Daily averages are retrospective; links use live values.'],
  driveSource:['仅展示桥接端为当前聊天单独记录的样本。','Only samples recorded separately for this chat are shown.'],
  driveMissing:['当前聊天没有可核验的独立九维样本。','No verified, chat-specific readings are available.'],
  driveMean:['人格日均','Daily average'],driveChatMean:['本聊天日均','Chat average'],
  drive0:['依恋表示对持续互动的牵挂。更新时超过 70 且高于亲密，会带动亲密上升。','Attachment reflects ongoing connection. Above 70 it nudges lower intimacy upward.'],
  drive1:['亲密表示互动中的亲近感。更新时超过 75 且高于依恋，会带动依恋上升。','Intimacy reflects closeness. Above 75 it nudges lower attachment upward.'],
  drive2:['喜悦记录愉快程度。更新时超过 75，有助于缓解压力。','Joy tracks positive feelings. Above 75 it helps ease stress.'],
  drive3:['好奇表示探索兴趣。更新时超过 75，会让喜悦略有上升。','Curiosity reflects interest in exploring. Above 75 it slightly lifts joy.'],
  drive4:['社交记录互动活跃度。更新时低于 30，依恋会略有下降。','Social energy reflects activity. Below 30 it slightly lowers attachment.'],
  drive5:['责任用来回顾任务牵挂。它不是完成度，也不会自动安排任务。','Duty tracks attention to tasks. It is not progress and does not schedule work.'],
  drive6:['思考用来回顾反思倾向，不代表推理能力，也不直接改变其他分数。','Reflection is a trend, not reasoning ability. It does not directly alter other scores.'],
  drive7:['压力记录紧张程度。更新时超过 60，会压低喜悦。','Stress tracks tension. Above 60 it reduces joy.'],
  drive8:['疲惫记录累积负担。更新时超过 60，会压低好奇。','Fatigue tracks accumulated strain. Above 60 it dampens curiosity.'],
  driver0:['桌面收到夸奖时可能上升。','Praise can raise this on desktop.'],driver1:['桌面收到夸奖时可能上升。','Praise can raise this on desktop.'],
  driver2:['桌面收到夸奖时会升高，受到责怪时会回落。','Desktop praise raises it, criticism lowers it.'],driver3:['桌面普通对话可能让它上升。','Ordinary desktop messages can increase it.'],
  driver4:['桌面普通对话可能让它上升，休息时回落。','Desktop messages can increase it; rest lowers it.'],driver5:['桌面端更新时会向基准值靠近。','Desktop updates pull this toward its baseline.'],
  driver6:['桌面受到责怪时可能上升。','Criticism can raise this on desktop.'],driver7:['桌面受到责怪时上升，听到道歉时回落。','Criticism raises this on desktop; apologies ease it.'],
  driver8:['桌面连续对话可能让它上升，休息时回落。','Desktop conversation can increase this; rest lowers it.'],
  atlasTitle:['记忆测绘','Memory atlas'],atlasDesktop:['桌面','Desktop'],atlasQQ:['QQ','QQ'],
  atlasToQQ:['点击切换到 QQ','Switch to QQ'],atlasToDesktop:['点击切换到桌面','Switch to desktop'],
  atlasRetry:['重试','Retry'],atlasReturn:['返回桌面','Back to desktop'],atlasBack:['返回记忆测绘','Back to the atlas'],
  atlasLoad:['正在读取记忆…','Loading memories…'],atlasTools:['原版管理工具','Management tools'],
  atlasRefresh:['刷新记忆','Reload memories'],atlasRefreshOK:['已重新读取当前记忆','Memories reloaded'],
  atlasError:['读取失败，请重试。','Could not load memories. Try again.'],
  atlasBinding:['QQ 尚未绑定。请在双端部署配置中指定一个私聊或群聊。','No QQ conversation is configured. Select a chat in the dual deployment settings.'],
  atlasDenied:['当前模式没有开放这个视图。','This view is not available in the current mode.'],
  atlasRender:['图谱暂时未能显示。可重试或从桌面进入原版管理工具。','The map could not be displayed. Retry or open desktop management tools.'],
  atlasEmpty:['这个视图还没有可显示的记忆。','No visible memories yet.'],
  atlasNoHits:['本轮没有可见命中，可按 / 搜索。','No visible hits in this turn. Press / to search.'],
  atlasHistory:['检索记录','Recall history'],atlasBudget:['预算与调度','Memory budget'],atlasArchive:['旧日档案','Archived memories'],
  atlasNoSignal:['暂未取得最新检索轨迹','Latest recall unavailable'],atlasMore:['有新记录，点控制台刷新','New records available. Reload from the console.'],
  atlasVerifying:['正在核对最新内容…','Checking the latest content…'],atlasNewKept:['发现新内容，已保留当前页面与草稿。','New content found. The current page and drafts were kept.']
}
Object.assign(MC_WORDS,atlasWords)
const REVIEW_CSS=`
  .mb-paper-root #sheet:has(.mb-review){--paper:var(--dsw-alias-bg-layer-1);--ink:var(--dsw-alias-label-primary);--text:var(--ink);--mute:var(--dsw-alias-label-secondary);--rule:var(--dsw-alias-border-l2);--fine:var(--dsw-alias-border-l1);--accent:var(--dsw-alias-brand-primary);--pale:var(--dsw-alias-bg-layer-2);color:var(--ink);background:var(--paper)}
  .mb-paper-root .cap[hidden],.mb-paper-root .hub[hidden]{display:none!important}
  .mb-paper-root .moodSide .mb-explain{font-size:clamp(12px,.88cqw,17px);line-height:1.55;color:var(--text);margin:.4em 0}
  .mb-paper-root .moodSide .mb-explain small{display:block;margin-top:.25em}
  .mb-paper-root .axis:focus-visible text{fill:var(--accent);text-decoration:underline}
  @container (max-height:740px){.mb-paper-root .moodSide{overflow-y:auto}.mb-paper-root .moodSide>*{flex-shrink:0}.mb-paper-root .moodSide>.scroll{min-height:6em}}
  .mb-review-node{position:absolute;z-index:2;right:var(--pad);bottom:3.8%;display:flex;align-items:center;gap:.65em;pointer-events:auto;background:var(--paper);padding:4px 0 4px 6px;font-size:clamp(12px,1cqw,19px)}
  .mb-review-node .i{width:2.15em;height:2.15em;border:1px solid currentColor;border-radius:50%;padding:.4em}
  .mb-review-node .mb-stem{height:1px;background:currentColor;width:clamp(12px,2cqw,48px);margin:0 -.65em}
  .mb-review-node .n{font-size:1.12em;font-weight:600}.mb-review-node .mb-date{color:var(--mute);font-size:.9em;letter-spacing:.07em;margin-left:1em}
  .mb-review .dataNums{gap:.65em;margin:.7em 0}.mb-review .dataNums .n{font-size:1.75em}
  .mb-review .entry,.mb-review .mb-line{overflow-wrap:anywhere;white-space:normal;text-align:left}
  .mb-review small{line-height:1.65}.mb-review .entry small{display:block}
  .mb-review .mb-line{line-height:1.6;margin:.6em 0}.mb-review .mb-line b{display:block}
  .mb-review .mb-value{display:block;min-width:0;overflow-wrap:anywhere}
  .mb-review label{display:block;margin:.65em 0;color:var(--text);font-size:.91em}
  .mb-review textarea{box-sizing:border-box;resize:vertical;background:var(--paper);color:var(--ink);border:1px solid var(--rule);font:inherit;padding:.55em;width:100%;margin-top:.24em;display:block}
  .mb-review textarea:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
  .mb-review .mb-error{color:var(--dsw-alias-state-error-primary);font-weight:bold;padding:.5em 0}.mb-review .cluster{flex-wrap:wrap}.mb-review .field{margin:.85em 0}
  @container (max-width:1050px){.mb-review-node .mb-date{display:none}.mb-review-node{bottom:1.1%;min-height:36px}}
  @container (max-width:520px){.mb-review-node .mb-stem,.mb-review-node .bar{display:none}.mb-review-node{gap:.4em}.legend{max-width:calc(100% - 175px);flex-wrap:wrap;row-gap:4px}main:has(.mb-review-node) #floatLabel{left:var(--pad);max-width:calc(100% - 175px);transform:none}}
  @container (max-width:380px){.legend span:last-child{display:none}}
`
function SurveyPanel(props){
  const [route,navigate]=useState({view:'desktop',serial:0})
  const memo=useRef({desktop:{},qq:{}})
  const change=(view,manager='',refresh=false,locator=null)=>navigate(previous=>({view,manager,refresh,locator,serial:previous.serial+1}))
  if(route.view==='desktop'&&route.manager)return h(ManagerGate,{...props,key:route.serial,atlasTool:route.manager,locator:route.locator,reread:()=>change('desktop','manage'),backToAtlas:()=>change('desktop')})
  return h(SurveySurface,{key:route.serial,route,change,memo:memo.current[route.view]})
}
function SurveySurface({route,change,memo}){
  const mount=useRef(null), [status,setStatus]=useState('atlasLoad')
  const who=route.view, desk=who==='desktop'
  useLayoutEffect(()=>{
    const node=mount.current, controller=new AbortController(), signal=controller.signal
    let disposed=false, drawing, lifetime, next, suspended=false, holding=false, initial, staleMask=null, deskStale=false, maskedNodes=[], maskedFocus=null
    const reads=createAtlasReadState()
    const release=()=>{
      clearTimeout(next);lifetime?.abort();drawing?.stop();drawing=null
    }
    const clearStaleMask=(restoreFocus=true)=>{
      if(staleMask){staleMask.remove();staleMask=null}
      for(const item of maskedNodes){
        if(item.inert)item.el.setAttribute('inert','');else item.el.removeAttribute('inert')
        item.el.style.visibility=item.visibility
        if(item.ariaHidden===null)item.el.removeAttribute('aria-hidden');else item.el.setAttribute('aria-hidden',item.ariaHidden)
      }
      maskedNodes=[]
      const focus=maskedFocus;maskedFocus=null
      if(restoreFocus&&focus&&focus.el&&focus.el.isConnected&&!focus.el.disabled&&focus.el.getClientRects().length){
        try{
          focus.el.focus({preventScroll:true})
          if(focus.selectionStart!=null&&'selectionStart' in focus.el){focus.el.selectionStart=focus.selectionStart;focus.el.selectionEnd=focus.selectionEnd}
        }catch{}
      }
    }
    const forget=()=>{holding=false;clearStaleMask(false);release();node.shadowRoot?.replaceChildren();if(disposed)reads.dispose()}
    const fail=key=>{if(!disposed){clearTimeout(next);controller.abort();forget();setStatus(key)}}
    const go=(target,manager,refresh,locator)=>{
      if(disposed||(!desk&&manager))return
      if(target==='invalidated'){
        clearTimeout(next);controller.abort();forget()
        for(const key of Object.keys(memo))delete memo[key]
        change('desktop');return
      }
      drawing?.save()
      change(target,manager,refresh,locator)
    }
    // Keep the old document and its focus/draft intact, but never show it as
    // current while a newer content stamp is being checked against a full read.
    function showStaleMask(){
      if(staleMask||disposed)return
      const frame=node.shadowRoot?.querySelector('.mb-paper-root')
      if(!frame)return
      const mask=document.createElement('div')
      mask.tabIndex=-1
      mask.setAttribute('role','status');mask.setAttribute('aria-live','polite')
      mask.style.cssText='position:absolute;inset:0;z-index:9999;display:grid;align-content:center;justify-items:center;padding:24px;background:var(--paper,#f5f4f0);color:var(--ink,#171816);font:inherit;text-align:center'
      mask.textContent=mcText('atlasVerifying')
      const root=node.shadowRoot,active=(root&&root.activeElement)||document.activeElement
      if(active&&active!==document.body&&frame.contains(active))maskedFocus={el:active,selectionStart:typeof active.selectionStart==='number'?active.selectionStart:null,selectionEnd:typeof active.selectionEnd==='number'?active.selectionEnd:null}
      // Cover the old tree and make it inert/hidden for keyboard, focus and
      // assistive technology. Previous inert/visibility states are restored.
      for(const selector of ['#app','#layer']){
        const el=frame.querySelector(selector)
        if(!el)continue
        maskedNodes.push({el,inert:el.hasAttribute('inert'),visibility:el.style.visibility,ariaHidden:el.getAttribute('aria-hidden')})
        el.setAttribute('inert','');el.style.visibility='hidden';el.setAttribute('aria-hidden','true')
      }
      frame.appendChild(mask);staleMask=mask
      try{mask.focus({preventScroll:true})}catch{}
    }
    const fullscreenFrame=()=>{const frame=node.shadowRoot?.querySelector('.mb-paper-root');return !!frame&&(document.fullscreenElement===frame||node.shadowRoot?.fullscreenElement===frame)}
    const applyTrace=(owner,response,ticket)=>{if(!disposed&&!signal.aborted&&drawing===owner&&reads.current(ticket))owner.update(response)}
    async function request(trace,gate){
      const useTrace=trace&&!(drawing&&drawing.legacyNoStamp)
      const res=await fetch(API+'/atlas?view='+who+(useTrace?'&trace=1':''),{signal:gate,cache:'no-store',credentials:'same-origin'})
      if(res.status===409)throw Error(desk?'atlasChanged':'atlasBinding')
      if(res.status===401||res.status===403)throw Error('atlasDenied')
      if(!res.ok)throw Error('atlasError')
      const data=await res.json().catch(()=>null)
      if(data?.ok!==true||data.version!=='0.1.9'||data.view!==who||!['desktop','dual'].includes(data.mode)||!validGeneration(data.generation)||
         (!desk&&data.mode!=='dual')||!Array.isArray(data.events)||!Number.isFinite(data.now)||
         (!useTrace&&(!Array.isArray(data.rows)||!Array.isArray(data.samples))))throw Error('atlasError')
      const stamp=atlasStampState(data)
      if(stamp==='invalid'||(useTrace&&stamp!=='valid'))throw Error('atlasError')
      trace=useTrace
      return trace?data:scopedAtlasSamples(data)
    }
    function invalidateOwner(owner){
      clearStaleMask(false)
      if(disposed||signal.aborted)return true
      if(owner&&drawing!==owner)return true
      if(owner&&owner.expireReview())return true
      go('invalidated');return true
    }
    // Called for a changed stamp or for a desktop surface returning from
    // invisibility. The mask is synchronous; the full read is bounded.
    async function refreshFull(owner,expectedStamp){
      if(reads.busy||disposed||signal.aborted||drawing!==owner)return
      const ticket=reads.beginFull();if(!ticket)return
      let applied=false
      showStaleMask()
      try{
        const fresh=await timedAtlasRead(lifetime.signal,gate=>request(false,gate),20000)
        if(disposed||signal.aborted||drawing!==owner||!reads.current(ticket))return
        if(validContentStamp(expectedStamp)&&fresh.contentStamp!==expectedStamp){invalidateOwner(owner);return}
        const verdict=atlasFullVerdict(owner.snapshot,fresh)
        if(verdict==='invalid'){invalidateOwner(owner);return}
        if(atlasStampState(fresh)==='valid'&&owner.snapshot.contentStamp!==fresh.contentStamp)owner.snapshot.contentStamp=fresh.contentStamp
        owner.update(fresh)
        applied=true
        if(drawing===owner)clearStaleMask()
      }catch(e){
        if(disposed||signal.aborted||drawing!==owner||!reads.current(ticket))return
        invalidateOwner(owner)
      }finally{
        reads.finishFull(ticket,applied)
        resumeAfterRead()
      }
    }
    const schedulePoll=owner=>{if(!disposed&&!signal.aborted&&drawing===owner)next=setTimeout(poll,5500)}
    async function poll(){
      const owner=drawing
      if(disposed||!owner)return
      if(reads.busy){schedulePoll(owner);return}
      if(!document.hidden&&!deskStale&&(node.getClientRects().length||fullscreenFrame())){
        const ticket=reads.beginTrace()
        if(!ticket){schedulePoll(owner);return}
        try{
          const legacy=owner.legacyNoStamp
          const response=await timedAtlasRead(lifetime.signal,gate=>request(true,gate),8000)
          if(!disposed&&!signal.aborted&&drawing===owner&&reads.current(ticket)){
            if(legacy){
              const verdict=atlasFullVerdict(owner.snapshot,response)
              if(verdict==='invalid')invalidateOwner(owner)
              else{
                if(atlasStampState(response)==='valid'&&owner.snapshot.contentStamp!==response.contentStamp)owner.snapshot.contentStamp=response.contentStamp
                applyTrace(owner,response,ticket)
              }
            }else{
              const verdict=atlasTraceVerdict(owner.snapshot,response)
              if(verdict==='ok')applyTrace(owner,response,ticket)
              else if(verdict==='changed')await refreshFull(owner,response.contentStamp)
              else invalidateOwner(owner)
            }
          }
        }catch(e){
          if(!disposed&&!signal.aborted&&drawing===owner&&reads.current(ticket)){
            if(!desk){
              if(owner.expireReview())return
              return fail(e.message==='atlasBinding'?'atlasBinding':'atlasError')
            }
            invalidateOwner(owner);return
          }
        }
      }
      schedulePoll(owner)
    }
    // The notice stays in the open sheet. Discard the entire old atlas, not
    // just its generation: records, bySource and event handlers belong together.
    function holdReview(identity,fromConsole){
      if(disposed||signal.aborted)return
      holding=true
      const requireStamp=validContentStamp(drawing?.snapshot?.contentStamp)
      clearStaleMask(false)
      release()
      for(const key of Object.keys(memo))delete memo[key]
      const root=node.shadowRoot,frame=root.querySelector('.mb-paper-root')
      const layer=root.querySelector('#layer'),sheet=root.querySelector('#sheet')
      const close=sheet.querySelector('[data-a="close"]'),retry=sheet.querySelector('[data-a="failure:retry"]')
      const warning=sheet.querySelector('[role="alert"]')
      frame.replaceChildren(layer);layer.replaceChildren(sheet)
      if(requireStamp)identity.requireStamp=true
      lifetime=new AbortController()
      const gate=lifetime.signal, opts={signal:gate}, d={type:'failures',invalidated:true,busy:false}
      const exit=()=>{if(!gate.aborted){lifetime.abort();change(who)}}
      close.addEventListener('click',exit,opts)
      sheet.addEventListener('keydown',event=>{
        if(event.key==='Escape'){event.preventDefault();exit()}
        if(event.key==='Tab'){
          event.preventDefault();(retry.disabled||root.activeElement===retry?close:retry).focus()
        }
      },opts)
      retry.addEventListener('click',async()=>{
        if(d.busy||gate.aborted||!holding||suspended||deskStale)return
        const ticket=reads.beginFull();if(!ticket)return
        let applied=false
        retry.disabled=true;close.focus({preventScroll:true});warning.textContent=mcText('failLoad')
        try{
          const {fresh,result}=await failureRetry(d,identity,gate)
          if(!gate.aborted&&holding&&reads.current(ticket)){install(fresh,{result,fromConsole});applied=true}
        }catch{
          // Both network failures and a hidden stale retry leave a read-only notice.
        }finally{
          reads.finishFull(ticket,applied)
          if(!gate.aborted&&holding){
            warning.textContent=mcText(desk?'failRetryError':'failReenter');retry.disabled=false
            if(!suspended&&!deskStale&&!document.hidden)retry.focus({preventScroll:true})
          }
          resumeAfterRead()
        }
      },opts)
      retry.focus({preventScroll:true})
    }
    function install(snapshot,review){
      if(disposed||signal.aborted)return
      holding=false;clearStaleMask(false);release();lifetime=new AbortController()
      const shadow=node.shadowRoot||node.attachShadow({mode:'open'})
      const frame=document.createElement('div'),style=document.createElement('style')
      frame.className='mb-paper-root';frame.tabIndex=-1;frame.setAttribute('lang','zh-CN')
      style.textContent=SURVEY_CSS+REVIEW_CSS;frame.innerHTML=SURVEY_MARKUP
      shadow.replaceChildren(style,frame)
      try{
        drawing=mountSurvey(frame,snapshot,go,memo,lifetime.signal,route,holdReview,review);setStatus('');next=setTimeout(poll,5500)
        if(desk&&(document.hidden||(!fullscreenFrame()&&(!node.getClientRects().length||!node.clientWidth||!node.clientHeight)))){deskStale=true;reads.hide();showStaleMask()}
      }
      catch{controller.abort();fail('atlasRender')}
    }
    async function loadAtlas(){
      if(reads.busy||disposed||signal.aborted||holding||suspended||deskStale)return
      const ticket=reads.beginFull();if(!ticket)return
      const load=initial=new AbortController()
      let applied=false
      try{
        const snapshot=await timedAtlasRead(load.signal,gate=>request(false,gate),20000)
        if(initial===load&&!suspended&&!signal.aborted&&reads.current(ticket)){install(snapshot);applied=true}
      }catch(error){
        if(initial===load&&!suspended&&!signal.aborted&&reads.current(ticket))fail(['atlasDenied','atlasBinding'].includes(error.message)?error.message:'atlasError')
      }finally{
        if(initial===load)initial=null
        reads.finishFull(ticket,applied)
        resumeAfterRead()
      }
    }
    // A QQ refresh may still own the busy slot when the tab reappears.
    // Its own finally must restart a missed load. A review notice, in
    // contrast, stays open until the reader explicitly retries or closes it.
    function resumeAfterRead(){
      if(disposed||signal.aborted)return
      if(desk){syncDeskVisibility();return}
      if(reads.resume(suspended,holding,initial,drawing,false)==='load')void loadAtlas()
    }
    // A read-only QQ surface may be rebound while a tab or sidebar is hidden.
    // Discard the old tree immediately. A full fresh projection, not a stale
    // trace or display name, is required before showing it again.
    function syncVisibility(){
      if(desk||disposed||signal.aborted)return
      const hidden=document.hidden||(!fullscreenFrame()&&(!node.getClientRects().length||!node.clientWidth||!node.clientHeight))
      if(hidden===suspended)return
      suspended=hidden
      if(hidden){
        reads.hide()
        initial?.abort();initial=null;forget()
        for(const key of Object.keys(memo))delete memo[key]
        setStatus('atlasLoad')
      }else void loadAtlas()
    }
    // Desktop keeps its old page while away, so cover it before it can be
    // painted again. A full read decides whether the old rows/samples survive.
    function syncDeskVisibility(){
      if(!desk||disposed||signal.aborted)return
      const hidden=document.hidden||(!fullscreenFrame()&&(!node.getClientRects().length||!node.clientWidth||!node.clientHeight))
      if(hidden){
        deskStale=true
        reads.hide()
        if(drawing)showStaleMask()
        return
      }
      if(!deskStale||reads.busy)return
      const action=reads.resume(false,holding,initial,drawing,true)
      deskStale=false
      if(action==='refresh')void refreshFull(drawing,null)
      else if(action==='load')void loadAtlas()
    }
    let visibility
    if(!desk){
      document.addEventListener('visibilitychange',syncVisibility,{signal})
      document.addEventListener('fullscreenchange',syncVisibility,{signal})
      visibility=new ResizeObserver(syncVisibility);visibility.observe(node)
      syncVisibility()
    }else{
      document.addEventListener('visibilitychange',syncDeskVisibility,{signal})
      document.addEventListener('fullscreenchange',syncDeskVisibility,{signal})
      visibility=new ResizeObserver(syncDeskVisibility);visibility.observe(node)
      syncDeskVisibility()
    }
    if(!suspended&&!deskStale)void loadAtlas()
    return ()=>{disposed=true;document.removeEventListener('fullscreenchange',desk?syncDeskVisibility:syncVisibility);visibility?.disconnect();initial?.abort();controller.abort();forget()}
  },[])
  const button=(label,act)=>h('button',{type:'button',onClick:act,style:{padding:'7px 12px',background:'var(--dsw-alias-bg-layer-1)',border:'1px solid var(--dsw-alias-border-l2)',borderRadius:'7px',color:'var(--dsw-alias-label-primary)',cursor:'pointer'}},mcText(label))
  return h('section',{'aria-label':mcText('atlasTitle'),'data-ms-build':BUILD,'data-atlas-view':who,style:{position:'relative',isolation:'isolate',display:'flex',flex:'1 1 auto',width:'100%',height:'100%',minWidth:0,minHeight:'min(360px, 80dvh)',overflow:'hidden',background:'var(--dsw-alias-bg-base)',color:'var(--dsw-alias-label-primary)'}},
    h('div',{ref:mount,style:{position:'absolute',inset:0,overflow:'hidden',containerType:'size'}}),
    status?h('div',{role:status==='atlasLoad'?'status':'alert',style:{position:'absolute',inset:0,display:'grid',alignContent:'center',justifyItems:'center',gap:'14px',padding:24,textAlign:'center'}},
    h('strong',null,mcText('atlasTitle')+' · '+mcText(desk?'atlasDesktop':'atlasQQ')),h('span',null,mcText(status)),
    status==='atlasLoad'?h('progress',{'aria-label':mcText('atlasLoad')}):h('div',{style:{display:'flex',gap:10}},button('atlasRetry',()=>change(who)),desk?button('atlasTools',()=>change('desktop','manage')):button('atlasReturn',()=>change('desktop')))):null)
}

function validGeneration(value){return typeof value==='string'&&/^[a-f0-9]{32}$/.test(value)}
function validContentStamp(value){return typeof value==='string'&&/^[a-f0-9]{32}$/.test(value)}
function atlasStampState(data){
  if(!data||typeof data!=='object'||!Object.prototype.hasOwnProperty.call(data,'contentStamp'))return 'legacy'
  return validContentStamp(data.contentStamp)?'valid':'invalid'
}
function atlasCanonical(value){
  if(Array.isArray(value))return '['+value.map(atlasCanonical).join(',')+']'
  if(value&&typeof value==='object')return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+atlasCanonical(value[key])).join(',')+'}'
  return JSON.stringify(value)??'undefined'
}
// Old rows must survive in order with their complete raw shape. New rows may
// be inserted around them; an edited, removed or reordered old row is unsafe.
function atlasRowsRetained(oldRows,newRows){
  if(!Array.isArray(oldRows)||!Array.isArray(newRows))return false
  let at=0
  for(const oldRow of oldRows){
    const needle=atlasCanonical(oldRow)
    let matched=false
    while(at<newRows.length){
      if(atlasCanonical(newRows[at])===needle){at++;matched=true;break}
      at++
    }
    if(!matched)return false
  }
  return true
}
function atlasSamplesRetained(oldSamples,newSamples){
  if(!Array.isArray(oldSamples)||!Array.isArray(newSamples))return false
  const left=new Map()
  for(const sample of newSamples){const key=atlasCanonical(sample);left.set(key,(left.get(key)||0)+1)}
  for(const sample of oldSamples){const key=atlasCanonical(sample),count=left.get(key)||0;if(!count)return false;left.set(key,count-1)}
  return true
}
function atlasAppendSafe(oldData,newData){
  if(!oldData||!newData)return false
  if((oldData.sampleScope??null)!==(newData.sampleScope??null))return false
  return atlasRowsRetained(oldData.rows,newData.rows)&&atlasSamplesRetained(oldData.samples,newData.samples)
}
function matchesAtlasSnapshot(snapshot,next){
  if(!snapshot||!next||!matchesView(snapshot,next)||next.mode!==snapshot.mode||next.name!==snapshot.name)return false
  const a=atlasStampState(snapshot),b=atlasStampState(next)
  if(a==='valid')return b==='valid'&&next.contentStamp===snapshot.contentStamp
  return a==='legacy'&&b==='legacy'
}
function atlasTraceVerdict(snapshot,next){
  if(!snapshot||!next||!matchesView(snapshot,next)||next.mode!==snapshot.mode||next.name!==snapshot.name)return 'invalid'
  const a=atlasStampState(snapshot),b=atlasStampState(next)
  if(a==='invalid'||b==='invalid')return 'invalid'
  if(a==='legacy')return b==='legacy'?'legacy':'invalid'
  if(b==='legacy')return 'invalid'
  return next.contentStamp===snapshot.contentStamp?'ok':'changed'
}
function atlasFullVerdict(snapshot,next){
  if(!snapshot||!next||!matchesView(snapshot,next)||next.mode!==snapshot.mode||next.name!==snapshot.name)return 'invalid'
  const a=atlasStampState(snapshot),b=atlasStampState(next)
  if(a==='invalid'||b==='invalid')return 'invalid'
  if(a==='valid'&&b==='legacy')return 'invalid'
  if(!atlasAppendSafe(snapshot,next))return 'invalid'
  if(a==='valid')return next.contentStamp===snapshot.contentStamp?'same':'append'
  return b==='valid'?'append':'legacy'
}
// Older hosts also identify as 0.1.9. Their unscoped personality data is
// unsuitable for a chat view, including on a fresh read after a failed edit.
function scopedAtlasSamples(data){
  return data.view==='qq'&&data.sampleScope!=='chat-session-v1'?{...data,samples:[]}:data
}
// atlas-read-state:start
function createAtlasReadState(){
  let epoch=0,active=null,full=null,disposed=false,baselinePending=false
  return {
    get epoch(){return epoch},
    get busy(){return !!full},
    get disposed(){return disposed},
    get baselinePending(){return baselinePending},
    hide(){
      if(disposed)return false
      active=null;epoch++;baselinePending=true;return true
    },
    beginTrace(){
      if(disposed||full)return null
      return active=Object.freeze({kind:'trace',epoch})
    },
    beginFull(){
      if(disposed||full)return null
      return active=full=Object.freeze({kind:'full',epoch:++epoch,baseline:baselinePending})
    },
    current(ticket){return !disposed&&!!ticket&&active===ticket},
    finishFull(ticket,applied=false){
      if(!full||ticket!==full)return false
      if(applied&&ticket===active&&ticket.baseline)baselinePending=false
      active=full=null;return true
    },
    resume(hidden,holding,initial,drawing,recheck){
      if(disposed||full||hidden||holding||initial)return 'wait'
      return !drawing?'load':recheck?'refresh':'wait'
    },
    dispose(){if(disposed)return;disposed=true;epoch++;active=full=null;baselinePending=false},
  }
}
// atlas-read-state:end
async function timedAtlasRead(parent,read,ms){
  if(parent.aborted)throw Error('inactive')
  const pending=new AbortController(),stop=()=>pending.abort()
  parent.addEventListener('abort',stop,{once:true})
  const timer=setTimeout(stop,ms)
  try{
    const expired=new Promise((_,reject)=>pending.signal.addEventListener('abort',()=>reject(Error('timeout')),{once:true}))
    return await Promise.race([read(pending.signal),expired])
  }finally{clearTimeout(timer);parent.removeEventListener('abort',stop)}
}
function reviewDraft(group){
  const draft={...group.review}
  if(group.status==='recurred')draft.proof=''
  return draft
}
function matchesView(snapshot,next){return validGeneration(snapshot.generation)&&next?.generation===snapshot.generation&&next.view===snapshot.view}
// Even an error with an explicit mismatched identity invalidates the sheet.
function failureResponse(res,result,snapshot){
  if(res.status===401||res.status===403||['viewChanged','atlasChatUnbound','desktopOnly'].includes(result?.code||result?.error))return 'invalidated'
  if((result?.view!==undefined||result?.generation!==undefined)&&!matchesView(snapshot,result))return 'invalidated'
  if(res.ok){
    if(!result)return 'invalidated'
    if(result.ok===true&&!matchesView(snapshot,result))return 'invalidated'
    return result.ok===true?'ok':'error'
  }
  return 'error'
}
function failureInvalidated(d){
  if(!d||d.type!=='failures')return
  d.result=null;d.draft=null;d.error='';d.busy=false;d.saving=false;d.confirm=false
  d.invalidated=true;d.retryGeneration=null
  d.id='';d.name='';d.revision='';d.verified=false;d.requestId=null;d.restoreIssue=null;d.add=false
  d.query='';d.filter='all';d.offset=0;d.scroll=0
}
function failureRetryPlan(d,currentGeneration){
  if(!d||d.type!=='failures'||!d.invalidated||d.busy||!validGeneration(currentGeneration))return {allowed:false,generation:null}
  return {allowed:true,generation:currentGeneration}
}
// A display name alone is not a binding. A new QQ generation requires a
// deliberate re-entry via the atlas rather than continuation in this sheet.
function failureFreshSnapshot(snapshot,next){
  if(!snapshot||!next||next.ok!==true||next.version!=='0.1.9')return false
  if(!['desktop','qq'].includes(next.view)||next.view!==snapshot.view||next.mode!==snapshot.mode||next.name!==snapshot.name)return false
  if(next.view==='qq'&&(next.mode!=='dual'||!matchesView(snapshot,next)))return false
  if(!validGeneration(next.generation)||!Array.isArray(next.rows)||!Array.isArray(next.samples)||!Array.isArray(next.events)||!Number.isFinite(next.now))return false
  const a=atlasStampState(snapshot),b=atlasStampState(next)
  if(a==='invalid'||b==='invalid')return false
  // A new-protocol surface (or a retry shell created from one) must receive a
  // legal stamp on the fresh full. The value may differ after an invalidation;
  // only the old backend, which never had a stamp, keeps the legacy path.
  if((snapshot.requireStamp===true||a==='valid')&&b!=='valid')return false
  return true
}
// No UI or old row references. A retry can only issue two fresh reads.
async function failureRetry(d,snapshot,signal,read=(url,options)=>fetch(url,options)){
  const plan=failureRetryPlan(d,snapshot.generation)
  if(!plan.allowed||signal.aborted)throw Error('inactive')
  d.busy=true
  const controller=new AbortController(),stop=()=>controller.abort()
  const timer=setTimeout(stop,15000),options={signal:controller.signal,cache:'no-store',credentials:'same-origin'}
  signal.addEventListener('abort',stop,{once:true})
  try{
    const res=await read(API+'/atlas?view='+snapshot.view,options)
    const fresh=await res.json().catch(()=>null)
    if(controller.signal.aborted||!res.ok||!failureFreshSnapshot(snapshot,fresh))throw Error('viewChanged')
    const params=new URLSearchParams({view:snapshot.view})
    const listRes=await read(API+'/failures?'+params,{...options,headers:{'x-memory-generation':fresh.generation}})
    const result=await listRes.json().catch(()=>null)
    if(controller.signal.aborted||failureResponse(listRes,result,fresh)!=='ok'||!failurePage(result)||result.offset!==0)throw Error('viewChanged')
    return {fresh:scopedAtlasSamples(fresh),result}
  }finally{d.busy=false;clearTimeout(timer);signal.removeEventListener('abort',stop)}
}
function failurePage(result){
  const count=n=>Number.isSafeInteger(n)&&n>=0
  const stats=result?.stats
  return !!stats&&[stats.total,stats.unique,stats.repeated,stats.verified,stats.cancelled,result.matched,result.offset].every(count)&&
    ['tool','turn','memory','pitfall'].every(k=>count(stats.byKind?.[k]))&&Array.isArray(result.items)&&
    result.items.every(g=>validGeneration(g?.id)&&validGeneration(g.revision)&&typeof g.name==='string'&&typeof g.code==='string'&&
      ['tool','turn','memory','pitfall'].includes(g.kind)&&['open','verified','recurred'].includes(g.status)&&count(g.count)&&
      Number.isFinite(g.firstAt)&&Number.isFinite(g.lastAt)&&Array.isArray(g.sources)&&g.sources.every(src=>Number.isFinite(src?.at)))
}
function savingReview(d){return d?.type==='failures'&&!!d.busy&&!!d.saving}
function pageOfIssues(offset,matched){return offset>=matched?Math.max(0,Math.floor((matched-1)/12)*12):offset}
function mountSurvey(surface,snapshot,go,memo,signal,route,holdReview,review){
  const dual=snapshot.mode==='dual',desktop=snapshot.view==='desktop',shadow=surface.getRootNode()
  const listen=(target,event,fn,opts={})=>target.addEventListener(event,fn,{...(typeof opts==='boolean'?{capture:opts}:opts),signal})
  const rectFor=el=>{
    const rect=el.getBoundingClientRect(),ref=surface.getBoundingClientRect()
    return new DOMRect(rect.left-ref.left,rect.top-ref.top,rect.width,rect.height)
  }
  const localX=e=>e.clientX-surface.getBoundingClientRect().left,localY=e=>e.clientY-surface.getBoundingClientRect().top
  let innerWidth=surface.clientWidth,innerHeight=surface.clientHeight
  const mobile=()=>(innerWidth<=840||innerWidth*10<=innerHeight*11)&&!(innerHeight<=600&&innerWidth*10>=innerHeight*11)
  const frames=new Set()
  function requestAnimationFrame(fn){
    if(signal.aborted)return 0
    const id=window.requestAnimationFrame(now=>{frames.delete(id);if(!signal.aborted)fn(now)})
    frames.add(id);return id
  }
  function cancelAnimationFrame(id){frames.delete(id);window.cancelAnimationFrame(id)}
  signal.addEventListener('abort',()=>{for(const id of frames)window.cancelAnimationFrame(id);frames.clear()},{once:true})
  const restore=()=>{
    if(memo.generation!==snapshot.generation)return
    for(const key of ['page','kind','zone','days','date','axis','moodAge','unit','period','speed','theme','entrance','grain','scatter','labels','cams','orbitShift']){
      if(memo[key]!==undefined)s[key]=memo[key]
    }
  }
  const save=()=>{
    // View-only options. A different personality never receives text, IDs, filters or history.
    memo.generation=snapshot.generation
    for(const key of ['page','kind','zone','days','date','axis','moodAge','unit','period','speed','theme','entrance','grain','scatter','labels','cams','orbitShift'])memo[key]=s[key]
  }
  'use strict';
const $=(s,el=surface)=>el.querySelector(s), $$=(s,el=surface)=>[...el.querySelectorAll(s)];
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v)),pad=(n,d=2)=>String(n).padStart(d,'0');
const esc=v=>String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const {sin,cos,PI,abs,hypot,round}=Math,TAU=PI*2;
function random(seed){return ()=>((seed=Math.imul(1664525,seed)+1013904223>>>0)/4294967296)}
const paths={
 failures:'M5 5a10 10 0 1 1-2 11M5 1v5H.5M12 6v7m0 4v.3',
 graph:'M5 16 11 6m2 0 6 10M7 19h10 M9 4a3 3 0 1 0 6 0 3 3 0 1 0-6 0M1 19a3 3 0 1 0 6 0 3 3 0 1 0-6 0M17 19a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
 clock:'M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0M12 5v7l5 3',orbit:'M5 12a7 7 0 1 0 14 0 7 7 0 1 0-14 0M20 5C16 4-1 13 1 18S26 9 23 6M21 5h.3',mood:'M1 13h5l4-9 5 16 4-9h4',
 search:'M2 10a8 8 0 1 0 16 0 8 8 0 1 0-16 0M16 16l6 6',layers:'M1 9l11-6 11 6-11 6zM1 14l11 6 11-6',down:'M5 9l7 7 7-7',expand:'M2 8V2h6m8 0h6v6m0 8v6h-6m-8 0H2v-6',collapse:'M8 2v6H2m20 0h-6V2M2 16h6v6m8 0v-6h6',
 recent:'M4 7a9.5 9.5 0 1 1-1.4 6M4 2v5h5M12 6v6l5 3',safe:'M12 2l8 3v6c0 6-5 9-8 11-3-2-8-5-8-11V5zM8.5 11l3 3 4.5-5',fading:'M12 2a10 10 0 0 0 2 20 M15 2.6h.2M18.5 4.6h.2M21 8h.2M22 12h.2M21 16h.2M18 19.8h.2 M10 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0',work:'M2 5h7l3 3h10v12H2zM2 11h20',person:'M7.5 7a4.5 4.5 0 1 0 9 0 4.5 4.5 0 1 0-9 0M4 21c0-8.5 16-8.5 16 0',archive:'M3 3h18v18H3zM3 9h18m-11 5h4',notes:'M5 3h14v13l-5 5H5zM14 21v-5h5M9 9h6',
 filter:'M2 6h20M5.5 12h13M9 18h6',list:'M2 5h1m4 0h15M2 12h1m4 0h15M2 19h1m4 0h15',all:'M4 4h5v5H4zM15 4h5v5h-5zM4 15h5v5H4zM15 15h5v5h-5z',trace:'M2 19a3 3 0 1 0 6 0 3 3 0 1 0-6 0M16 5a3 3 0 1 0 6 0 3 3 0 1 0-6 0M8 19h8c5 0 5-7 0-7H8c-5 0-5-7 0-7h8',sliders:'M2 6h4m4 0h12M2 12h13m4 0h3M2 18h6m4 0h10M6 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0M15 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0M8 18a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
 plus:'M4 12h16M12 4v16',minus:'M4 12h16',center:'M4 12a8 8 0 1 0 16 0 8 8 0 1 0-16 0M12 1v4m0 14v4M1 12h4m14 0h4M11 12a1 1 0 1 0 2 0 1 1 0 1 0-2 0',close:'M5 5l14 14M19 5 5 19',left:'M15 5l-7 7 7 7',right:'M9 5l7 7-7 7',go:'M3 12h18m-7-7 7 7-7 7',play:'M6 3v18l14-9z',pause:'M7 4v16M17 4v16',replay:'M5 7a9 9 0 1 1-2 9M4 2v6h6',check:'M3 13l6 6L21 5',back:'M21 12H3m7-7-7 7 7 7',arrow:'M5 19 19 5M5 5h14v14',edit:'M4 17 18 3l3 3L7 20l-4 1zM14 7l3 3'};
function icon(n){return `<svg aria-hidden="true" viewBox="0 0 24 24" class="i ${n==='down'?'caret':''}"><path d="${paths[n]}" ${n==='all'?'fill="currentColor"':''}/></svg>`}
function btn(a,html,cls='',title='',attr=''){return `<button data-a="${a}" class="${cls}" ${title?`aria-label="${esc(title)}" title="${esc(title)}"`:''} ${attr}>${html}</button>`}
const ib=(a,n,title,attr='')=>btn(a,icon(n),'icon',title,attr),chip=(a,label,on)=>btn(a,label,'chip'+(on?' on':''),'',`aria-pressed="${!!on}"`);
const hr='<div class="line"></div>',bar='<i class="bar"></i>',spacer='<div class="spacer"></div>';
const tabs=[['图谱','记忆图谱','MEMORY ATLAS','graph'],['时间轴','时间轴','CHRONICLE','clock'],['记忆轨道','记忆轨道','MEMORY ORBIT','orbit'],['情绪','情绪观测','EMOTION SURVEY','mood']];
const zones=[['旧日记忆','ARCHIVE','archive','在时间推演里，达到 130 天的普通记录会进入旧档。'],['消散区','FADING','fading','距创建或上次手动复习已满 30 天、未满 130 天的记录。'],['安全区','PRESERVED','safe','完整保留期内的较早记录，以及固定文档和知识。'],['近三天','RECENT','recent','最近三个自然日留下的记录。'],['工作记忆','WORKSPACE','work','在这里查看约定和手头任务。'],['熟悉的人','PEOPLE','person','常驻人物卡与关联的对话。'],['随手笔记','NOTES','notes','没来得及归类的想法，可以先记在这里。']];
const kinds=['全部','对话','文档','人物','约定'],bands=['常驻','安全区','消散区','旧档'],bandNote=['人物与固定文档','0 – 29 天','30 – 129 天','130 天起'];
// Classic atlas / read-only projection. No imports, exports, writes, clocks or randomness.
// Inserted in place of the fake-data sketch, inside a function with snapshot, round, clamp, pad, zones, kinds.
const dims = ['依恋', '亲密', '喜悦', '好奇', '社交', '责任', '思考', '压力', '疲惫'];
const DAY = 86400000;
const PROJECTION_DRIVE_ORDER = ['attachment', 'intimacy', 'joy', 'curiosity', 'social', 'duty', 'reflection', 'stress', 'fatigue'];
const CORE_KINDS = new Set(['persona', 'memory', 'diary', 'topic', 'person', 'promise']);
const EXEMPT_KINDS = new Set([...CORE_KINDS, 'knowledge', 'document']);
const finite = value => typeof value === 'number' && Number.isFinite(value);
const textOf = value => typeof value === 'string' ? value : '';
const validInstant = value => finite(value) && Math.abs(value) <= 8.64e15;
const validDate = age => Number.isSafeInteger(age) && Math.abs(age * DAY) <= 8.64e15;

// A local calendar day, independent of the display zone. Anchor is UTC midnight for date arithmetic.
const anchorMs = validInstant(snapshot?.now) ? snapshot.now : Date.now();
const nowMs = anchorMs;
const anchorDate = new Date(anchorMs);
const anchor = Date.UTC(anchorDate.getFullYear(), anchorDate.getMonth(), anchorDate.getDate());
const ymd = age => validDate(age) ? new Date(anchor - age * DAY).toISOString().slice(0, 10).replaceAll('-', '.') : '';
const md = age => ymd(age).slice(5);
const dayNo = at => { const d = new Date(at); return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY); };
const currentDay = dayNo(anchorMs);
const ageOf = at => Math.max(0, currentDay - dayNo(at));
const futureMs = d => Math.max(0, finite(d) ? d : 0) * DAY;
const lifeAge = (r, d) => r.at === null ? 0 : Math.max(0, (nowMs - r.at) / DAY + futureMs(d) / DAY);

// Calendar dates are local; only lifespan uses elapsed time. A missing clock must not
// make a record look like a new one or give it an invented 1970 timestamp.
const records = [], byId = new Map(), bySource = new Map();
const usedIds = new Set();
const sourceIds = new Set();
const usedCodes = new Set();
const rows = snapshot?.ok === true && Array.isArray(snapshot.rows) ? snapshot.rows : [];
function stableId(sourceId) {
  // FNV-1a with avalanche mixing; the record's source id, not its arrival order, seeds the id.
  let h = 2166136261;
  for (let i = 0; i < sourceId.length; i++) { h ^= sourceId.charCodeAt(i); h = Math.imul(h, 16777619); }
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  return (h >>> 0) || 1;
}
for (const row of rows) {
  if (!row || typeof row !== 'object') continue;
  const sourceId = String(row.id ?? '');
  if (!sourceId || sourceIds.has(sourceId)) continue;
  sourceIds.add(sourceId);
  let id = stableId(sourceId);
  while (usedIds.has(id)) id = id % 4294967295 + 1;
  usedIds.add(id);
  let codeNo = records.length + 1;
  while (usedCodes.has(codeNo)) codeNo++;
  const code = 'M' + pad(codeNo, 3);
  usedCodes.add(code);
  const kind = textOf(row.kind), zone = textOf(row.zone);
  const anchorValue = finite(row.anchorAt) ? row.anchorAt : NaN;
  const sourceAt = finite(anchorValue) && anchorValue > 0 && Number.isFinite(new Date(anchorValue).getTime()) ? anchorValue : null;
  const created = validInstant(row.createdAt) && row.createdAt > 0 ? row.createdAt : sourceAt;
  const age = created === null ? 100000001 : ageOf(created);
  const date = created === null ? null : new Date(created);
  const minute = date ? date.getHours() * 60 + date.getMinutes() : 0;
  const forgotten = !CORE_KINDS.has(kind) && zone === 'dust';
  const core = CORE_KINDS.has(kind);
  const exempt = EXEMPT_KINDS.has(kind);
  const readable = clamp(Math.trunc(Number(row.level)), 0, 4) || 0;
  let type = 1;
  if (kind === 'person') type = 3;
  else if (['document', 'knowledge', 'memory', 'diary', 'note'].includes(kind)) type = 2;
  else if (kind === 'promise') type = 4;
  const r = {
    id, code, sourceId, kind, at: sourceAt, age, elapsedMs: sourceAt === null ? 0 : nowMs - sourceAt,
    date: date ? ymd(age) : '日期未记录', time: date ? pad(Math.floor(minute / 60)) + ':' + pad(minute % 60) : '—',
    minute, createdAt: created, anchorAt: sourceAt, project: '', title: textOf(row.title) || textOf(row.text).slice(0, 24) || '（无标题）',
    body: textOf(row.text), tags: Array.isArray(row.keywords) ? row.keywords.filter(value => typeof value === 'string') : [],
    topic: sourceId, type, zone: 2, pinned: false, pin: Boolean(row.pin), core, exempt, forgotten,
    level: readable, mood: null, rawLevel: readable, rawZone: zone,
  };
  records.push(r); byId.set(id, r); bySource.set(sourceId, r);
}
const rec = id => { const key = typeof id === 'number' ? id : (typeof id === 'string' && /^[0-9]+$/.test(id) ? Number(id) : NaN); return Number.isInteger(key) && key > 0 ? byId.get(key) : undefined; };
const newest = (a, b) => a.age - b.age || b.minute - a.minute || b.id - a.id;
const lifeProtected = r => r.core || r.exempt;
const bandOf = (r, d) => {
  if (r.exempt) return 0;
  if (r.forgotten) return 3;
  const age = lifeAge(r, d);
  return age >= 130 ? 3 : age < 30 ? 1 : 2;
};
const rate = (r, d) => {
  if (r.forgotten) return 0;
  if (r.exempt || r.core) return 100;
  const x = lifeAge(r, d);
  if (x <= 30) return clamp(100 - 50 * x / 30, 0, 100);
  return clamp(50 * (1 - (x - 30) / 100), 0, 100);
};
const level = (r, d) => {
  if (r.exempt || r.core) return '原文';
  if (r.forgotten) return '残影';
  const x = lifeAge(r, d);
  return x < 30 ? '原文' : x < 80 ? '摘要' : x < 130 ? '关键词' : '残影';
};
// Keep the legacy numeric region indexes, but never put a protected record into archive/dissipating.
// Old recent zone is three natural days: today, yesterday, day before yesterday (0..2).
for (const r of records) {
  if (r.kind === 'person') r.zone = 5;
  else if (r.kind === 'promise') r.zone = 4;
  else if (['memory', 'diary', 'note'].includes(r.kind)) r.zone = 6;
  else if (!lifeProtected(r) && r.age < 3 && bandOf(r, 0) === 1) r.zone = 3;
  else r.zone = [2, 2, 1, 0][bandOf(r, 0)];
  r.pinned = bandOf(r, 0) === 0;
}

// Daily mood contains means of real, complete samples only. Missing/invalid days never enter the Map.
const moodDays = new Map();
const moodSums = new Map();
if (snapshot?.ok === true && Array.isArray(snapshot.samples)) {
  for (const sample of snapshot.samples) {
    if (!sample || !finite(sample.at) || !sample.drives || typeof sample.drives !== 'object') continue;
    const values = PROJECTION_DRIVE_ORDER.map(key => sample.drives[key]);
    if (!values.every(value => finite(value) && value >= 0 && value <= 100)) continue;
    const age = currentDay - dayNo(sample.at);
    if (!Number.isSafeInteger(age)) continue;
    let sum = moodSums.get(age);
    if (!sum) { sum = { values: new Array(dims.length).fill(0), count: 0 }; moodSums.set(age, sum); }
    for (let i = 0; i < dims.length; i++) sum.values[i] += values[i];
    sum.count++;
  }
}
for (const [age, sum] of moodSums) moodDays.set(age, sum.values.map(value => value / sum.count));

















































const cam=()=>({k:1,x:0,y:0});
const s={page:0,kind:0,zone:-1,days:0,selected:0,focus:3,cams:[cam(),null,cam()],horizon:0,axis:1,moodAge:0,date:0,unit:0,period:7,
 speed:matchMedia('(prefers-reduced-motion: reduce)').matches?0:1,entrance:'tiles',grain:true,scatter:true,labels:true,trace:null,history:[],theme:'paper',panel:null,stack:[],menu:'',returnFocus:null,auto:false};
function visible(){return records.filter(r=>(!s.kind||r.type===s.kind)&&(s.zone<0||r.zone===s.zone)&&(!s.days||r.age<s.days)).sort(newest)}
function clearFilter(){s.kind=0;s.zone=-1;s.days=0}
const filtered=()=>!!s.kind||s.zone>=0||!!s.days;

const app=$('#app'),view=$('#view'),menu=$('#menu'),layer=$('#layer'),sheet=$('#sheet'),body=$('#body'),tip=$('#tip');
let shown=[],plane=null,toastTimer,hovered=null,dirty=false,t=0,lastFrame=0,lastTime=0,resizeFrame=0,stepAt=0,forecastAt=0,tipKey='',activeZone=-1;
function toast(msg){let el=$('#toast');el.hidden=false;el.textContent=msg;clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.hidden=true,2400)}
function blank(title,desc,actions=''){return `<div class="blank"><h3>${esc(title)}</h3><p>${esc(desc)}</p><div class="cluster">${actions}</div></div>`}
function paper(){const a=document.createElement('canvas');a.width=a.height=128;const c=a.getContext('2d'),p=c.createImageData(128,128),rnd=random(10);for(let i=0;i<p.data.length;i+=4){const v=round(rnd()*250);p.data.set([v,v,v,130],i)}c.putImageData(p,0,0);$('.grain').style.backgroundImage=`url(${a.toDataURL()})`}
// Classic 3.9 · The page, live sheet, SVG pen and canvas share one paper choice.
// Ink is the existing black-on-light-paper edition, not an inverted page.
const classicPapers = {
  paper: {
    label: '暖白', paper: '#f5f4f0', accent: '#194dd6', pale: '#e6ebf8',
    mid: '#95a9c7', light: '#c3cede', rule: '#8694a6', fleck: '#fdfbf4'
  },
  white: {
    label: '素白', paper: '#fcfcfa', accent: '#194dd6', pale: '#e6ebf8',
    mid: '#a2bffc', light: '#d2e1ff', rule: '#829ed4', fleck: '#ffffff'
  },
  ink: {
    label: '黑墨', paper: '#f5f4f0', accent: '#393e3b', pale: '#e2e4e0',
    mid: '#777c78', light: '#b7bcb6', rule: '#858983', fleck: '#f9f8f4'
  }
};
function appearance(){
  surface.classList.toggle('still',!s.speed);
  surface.style.setProperty('--speed',s.speed?1/s.speed:1);
  $('.grain').hidden=!s.grain;
  const palette=classicPapers[s.theme], root=surface.style;
  for(const key of ['paper','accent','pale'])root.setProperty('--'+key,palette[key]);
  invalidate();
}
function initBars(){
 $$('[data-icon]').forEach(el=>el.outerHTML=icon(el.dataset.icon));$('nav').innerHTML=tabs.map(([n,,e,i],j)=>btn('page:'+j,icon(i)+n,'',n)).join('');
 $('.actions').innerHTML=[['trace','检索轨迹','trace'],['archive','浏览档案','archive'],['console','控制台','sliders']].map(([a,n,i])=>btn(a,icon(i)+`<span>${n}</span>`,'',n)).join('');
}
function bars(){
 const [name,h,sub]=tabs[s.page];
 $$('nav button').forEach((el,i)=>i===s.page?el.setAttribute('aria-current','page'):el.removeAttribute('aria-current'));
 $('h1').textContent=h;$('.sub span').textContent=sub;
 $('.kinds').innerHTML=kinds.map((v,i)=>btn('kind:'+i,(i?'':icon('all'))+v,s.kind===i?'on':'',v,`aria-pressed="${s.kind===i}"`)).join('');
 const n=s.page===0?'7 个分区':s.page===1?`${new Set(shown.map(r=>r.date)).size} 天`:s.page===2?(s.horizon?`推演 +${s.horizon} 天`:'当前分布'):'9 个维度';
 $('#stats').innerHTML=`<span><span class="n">${shown.length}</span>条记录</span>${bar}<span>${n.replace(/^(\d+) /,'<span class="n">$1</span>')}</span>`+(filtered()?btn('clear','清除筛选'):'');
 $('#viewtools').innerHTML=btn('filter',icon('filter')+'筛选'+(filtered()?'<i class="badge"></i>':icon('down')),'','筛选')+bar+ib('archive','list','档案列表');
 if(s.page===1)$('#mid').innerHTML=ib('older','left','较早一组')+btn('latest','最新','n')+ib('newer','right','较晚一组');
 else if(s.page===3)$('#mid').innerHTML=[3,5,7].map(d=>btn('period:'+d,d+' 天',d===s.period?'sel':'')).join('');
 else $('#mid').innerHTML=ib('zoom:-1','minus','缩小')+btn('fit',`${round(s.cams[s.page].k*100)}%`,'n','重置缩放')+ib('zoom:1','plus','放大')+bar+ib('fit','center','复位视角');
 $('.actions [data-a=trace]').classList.toggle('sel',s.page===2&&!!s.trace);floatLabel();
}
function floatLabel(){const el=$('#floatLabel'),r=rec(s.selected);el.hidden=!r||s.page!==0||!shown.includes(r);if(!el.hidden)el.innerHTML=icon('center')+`<span class="ellipsis">${esc(r.title)}</span>`+icon('arrow')}
function startAnim(el,cls){el.classList.remove(cls);void el.offsetWidth;if(s.speed)el.classList.add(cls)}
function render(anim=false){
 clearHover();activeZone=-1;plane=null;invalidate();surface.classList.add('no-hover');shown=visible();if(!shown.includes(rec(s.selected)))s.selected=0;
 view.classList.toggle('long',s.page>=2);view.innerHTML='';view.scrollTop=0;bars();
 if(s.page===0)atlas();if(s.page===1)timeline();if(s.page===2)orbit();if(s.page===3)mood();
 if(anim){startAnim($('#wipe'),'sweep');startAnim($('#title'),'arrive');startAnim(view,'arrive')}
 if(plane)paint();
 syncGraph();
 if(anim)inkMotion.page();
}
function page(p){if(p!==s.page){s.auto=false;if(s.trace)s.trace.running=false}s.page=p;hideMenu();closePanel(false);render(true)}
// Preserve the original paper curves, anchors, and deterministic record placement.
const hubDef=[[172,0,132,606,1,1],[449,0,426,216,-1,1],[505,1,483,709,1,1],[800,0,800,315,-1,0],[1128,1,1165,216,-1,-1],[1102,0,1142,709,1,-1],[1428,1,1467,606,1,-1]];
const phase=x=>(x-172)*PI/628;
function traceY(x,b,z=0){
 const u=phase(x),mid=456+9.6*sin(u*1.5+.52)+6.6*cos(u*2.5-.54);
 const y=b?mid+(128+14*cos(1.5*u))*sin(u-.073*sin(2*u)+.09*sin(u)):mid-(135+10*sin(.94*u-1.9))*sin(u+.105*sin(2*u)+.113*sin(u));
 const a=b?37*sin(1.72*u-1.26)-12*cos(2.81*u):39*sin(1.42*u+.53)+17*sin(3*u-1.7),k=b?17*cos(2.3*u+.36):20*sin(2.41*u-.7);
 return y+(a*z+k*(z*z-.065))*(1-.65*Math.exp(-(((x-800)/93)**2)));
}
function line(c,points,color,w=1){c.beginPath();for(const [x,y] of points)c.lineTo(x,y);c.strokeStyle=color;c.lineWidth=w;c.stroke()}
function dot(c,x,y,r,fill,stroke,w=1){c.beginPath();c.arc(x,y,r,0,TAU);if(fill){c.fillStyle=fill;c.fill()}if(stroke){c.strokeStyle=stroke;c.lineWidth=w;c.stroke()}}

const atlasDots=new Map();
function placeAtlas(){
 const grid=new Map(),rnd=random(3850),hubs=hubDef.map(([x,b])=>[x,traceY(x,b)]);
 for(const r of records){if(atlasDots.has(r.id))continue;
  const [lo,hi,branch]=[[78,246,0],[246,623,0],[290,628,1],[631,991,-1],[1020,1250,1],[1143,1166,0],[1340,1534,1]][r.zone];
  let best=null,clearance=-Infinity;
  for(let i=0;i<(records.length>320?16:120);i++){
   const b=branch===-1?Math.floor(rnd()*2):branch,x=lo+(hi-lo)*rnd(),y=traceY(x,b,2*rnd()-1)+(rnd()+rnd()-1)*22;
   const radius=r.type===3?3.35:1.45+rnd()**1.4*1.65;
   let room=Math.min(...hubs.map(([a,h],j)=>hypot(x-a,y-h)-(j===3?46:25)));
   if((abs(x-505)<7&&y>566)||(abs(x-449)<7&&y<325))continue;
   const gx=Math.floor(x/18),gy=Math.floor(y/18);
   for(let u=gx-1;u<=gx+1;u++)for(let v=gy-1;v<=gy+1;v++){
    const near=grid.get(u*256+v);if(near)for(const p of near)room=Math.min(room,hypot(x-p.x,y-p.y)-radius-p.radius);
   }
   if(room>clearance){best={x,y,b,radius};clearance=room}if(room>6)break;
  }
  if(!best)best={x:lo+(hi-lo)*.5,y:traceY((lo+hi)/2,0),b:0,radius:2};
  const id=Math.floor(best.x/18)*256+Math.floor(best.y/18);
  if(!grid.has(id))grid.set(id,[]);grid.get(id).push(best);atlasDots.set(r.id,best);
 }
}
function openPlane(orbitMode=false){
 const host=$('#plane'),el=$('canvas',host),w=host.clientWidth,h=host.clientHeight,scale=Math.min(2,window.devicePixelRatio||1);
 el.width=round(w*scale);el.height=round(h*scale);const c=el.getContext('2d');c.setTransform(scale,0,0,scale,0,0);
 const style=getComputedStyle(surface);
 plane={host,el,c,w,h,cam:s.cams[s.page],orbit:orbitMode,points:[],hubs:[],compact:mobile(),paper:style.getPropertyValue('--paper').trim(),accent:style.getPropertyValue('--accent').trim(),ink:'#171816',drag:null,pointer:null};
 bindPlane(plane);
}
const planeHTML=(extra='',inside='')=>`<div id="plane" class="${extra}"><canvas class="canvas" tabindex="0" role="group" aria-label="记忆点。方向键逐点选择，回车查看，滚轮缩放，拖动平移。也可打开浏览档案。"></canvas>${inside}</div>`;
function atlas(){
 placeAtlas();
 const counts=zones.map((_,i)=>shown.filter(r=>r.zone===i).length);if(!filtered())counts[0]=snapshot.archiveCount;
 const over=zones.map(([label,en,key],i)=>{
  const count=counts[i],cls=(count?'':' empty')+(s.focus===i?' focus':''),a='zone:'+i;
  return btn(a,icon(key),'hub'+cls,`${label} · ${count} 条`)+btn(a,`<span class="en">${en}</span><span class="numrow"><b>${label}</b>${bar}<span class="n">${pad(count)}</span></span>`,'cap'+cls,`查看${label}`);
 }).join('');
 view.innerHTML=planeHTML('',`<div class="over">${over}</div>`)+`<div class="legend row"><span><i class="sample recent"></i>近三天</span><span><i class="sample"></i>其他记忆</span><span><i class="pin"></i>本轮命中</span></div>`+failureNode();
 openPlane();const p=plane;p.members=new Set(shown.map(r=>r.id));
 p.field=paperFieldOrder();p.fieldEdges=paperFieldEdges(p);
 p.hubs=zones.map((_,i)=>({el:$$('.hub')[i],label:$$('.cap')[i],count:counts[i]}));
 for(const [i,item] of p.hubs.entries())for(const el of [item.el,item.label]){
  el.onpointerenter=()=>{clearHover();activeZone=i;item.el.classList.add('lit');item.label.classList.add('lit');invalidate()};
  el.onpointerleave=()=>{activeZone=-1;item.el.classList.remove('lit');item.label.classList.remove('lit');invalidate()};
 }
 positionAtlas();
}
function project(p,x,y){const a=p.cam;return [(x-p.w/2)*a.k+p.w/2+a.x,(y-p.h/2)*a.k+p.h/2+a.y]}
// Paper motes only. The atlas, its rotation and its binding to atPoint stay outside.
const drawPaperMotes=(function(){

 'use strict';

 var TAU = Math.PI * 2;
 var INK = '#171816';
 var BLUE = '#194dd6';

 function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
 function smooth(a, b, v) { var t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
 function finite(v) { return typeof v === 'number' && isFinite(v); }

 // Fixed seed, fixed emission bank: no clocks, random calls, or accumulated state.
 function seeded(seed) {
  var s = seed >>> 0;
  return function () {
   s = (s + 0x6D2B79F5) >>> 0;
   var t = s;
   t = Math.imul(t ^ (t >>> 15), t | 1);
   t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
   return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
 }

 function grain(q, rnd, dx, dz, reach, blue, compactSingle) {
  var g = {
   dx: dx, dz: dz, blue: blue,
   reach: reach,
   fan: q.fanBias + (rnd() - 0.5) * q.fanWidth,
   flow: q.flowBase * (0.72 + rnd() * 0.56),
   curl: (rnd() - 0.5) * (compactSingle ? 3.0 : 5.6),
   phase: rnd() * TAU,
   size: (compactSingle ? 0.72 : 0.70) + Math.pow(rnd(), 1.78) * (compactSingle ? 0.92 : 0.96),
   width: 0.86 + rnd() * 0.32,
   height: 0.86 + rnd() * 0.28,
   round: rnd() < 0.43,
   trail: rnd() < 0.30,
   alpha: 0.34 + Math.pow(rnd(), 1.16) * 0.46,
   life: q.lifeBase * (0.72 + rnd() * 0.36),
   delay: 0
  };
  if (g.blue) g.alpha = 0.56 + rnd() * 0.27;
  return g;
 }

 // Small simultaneous puffs: nearby birth positions share a strand and a beat,
 // but each grain gets its own reach, size, flight life and roll.
 function makeClusters() {
  var rnd = seeded(0x5EED51), bank = [];
  for (var k = 0; k < 16; k++) {
   var sign = k % 4 < 2 ? 1 : -1;
   var q = {
    id: k, b: k % 2, sign: sign,
    x: 46 + (k + 0.16 + rnd() * 0.68) * (1508 / 16),
    z: sign * (0.43 + rnd() * 0.42),
    spread: 6.5 + rnd() * 7.5,
    period: 4.75 + rnd() * 3.35,
    reachBase: 29 + rnd() * 21,
    flowBase: 2.3 + rnd() * 6.1,
    fanWidth: 24 + rnd() * 13,
    fanBias: (rnd() - 0.5) * 11,
    lifeBase: 1.82 + rnd() * 0.80
   };
   var count = 5 + Math.floor(rnd() * 3);
   var accented = k % 5 === 2 ? 1 + Math.floor(rnd() * (count - 1)) : -1;
   var grains = [], last = 0;
   for (var j = 0; j < count; j++) {
    var g = grain(q, rnd,
     (rnd() - 0.5) * 2 * q.spread,
     (rnd() - 0.5) * 0.14,
     q.reachBase * (0.50 + rnd() * 0.72),
     j === accented, false);
    if (rnd() < 0.14) g.size += 0.20;
    g.delay = j === 0 ? 0 : 0.035 + rnd() * 0.385;
    if (g.delay + g.life > last) last = g.delay + g.life;
    grains.push(g);
   }
   // Always leave an invisible rest between puffs, including at the cycle wrap.
   if (q.period < last + 1.30) q.period = last + 1.30;
   q.offset = rnd() * q.period;
   q.rank = rnd();
   q.grains = grains;
   bank.push(q);
  }
  return bank;
 }

 // Solitary, softer grains break up the rhythm between the puffs.
 function makeSingles() {
  var rnd = seeded(0xC0FFEE), bank = [], total = 38;
  for (var k = 0; k < total; k++) {
   var sign = (k + Math.floor(k / 5)) % 2 === 0 ? 1 : -1;
   var q = {
    id: k, b: k % 2, sign: sign,
    x: 30 + (k + 0.18 + rnd() * 0.64) * (1540 / total),
    z: sign * (0.26 + rnd() * 0.66),
    period: 4.65 + rnd() * 3.65,
    reachBase: 21 + rnd() * 22,
    flowBase: 2.0 + rnd() * 6.7,
    fanWidth: 13 + rnd() * 12,
    fanBias: (rnd() - 0.5) * 7,
    lifeBase: 1.52 + rnd() * 1.04
   };
   var g = grain(q, rnd, 0, 0, q.reachBase * (0.77 + rnd() * 0.32), k % 7 === 3, true);
   if (rnd() < 0.13) g.size += 0.16;
   if (q.period < g.life + 1.22) q.period = g.life + 1.22;
   q.offset = rnd() * q.period;
   q.rank = rnd();
   q.grains = [g];
   bank.push(q);
  }
  return bank;
 }

 var clusterBank = makeClusters(), singleBank = makeSingles();
 function ranked(bank) { return bank.slice().sort(function (a, b) { return b.rank - a.rank; }); }
 var clustersWide = ranked(clusterBank), singlesWide = ranked(singleBank);
 var clustersCompact = clustersWide.slice(0, 11), singlesCompact = singlesWide.slice(0, 22);
 
 

 // atPoint(x,b,0) is the moving spine of one ink line. Its z derivative gives
 // the outward direction on screen; an x derivative gives the along-line
 // direction (rightward on the wide sheet, downward on the tall sheet).
 function flight(q, g, age, u, atPoint, scale, X) {
  var x = q.x + g.dx, b = q.b, z = q.z + g.dz;
  var anchor = atPoint(x, b, z), centre = atPoint(x, b, 0);
  var rx = anchor[0] - centre[0], ry = anchor[1] - centre[1], rl = Math.sqrt(rx * rx + ry * ry);
  var span = q.grains.length > 1 ? 14 : 19;
  var ahead = atPoint(x + span, b, 0), behind = atPoint(x - span, b, 0);
  var tx = ahead[0] - behind[0], ty = ahead[1] - behind[1], tl = Math.sqrt(tx * tx + ty * ty);
  if (!(tl > 1e-7) || !finite(tl)) { tx = 1; ty = 0; tl = 1; }
  tx /= tl; ty /= tl;
  // A rotating sheet passes edge-on. Ease through that projection instead
  // of flipping the outward normal and teleporting an entire puff.
  var norm = Math.hypot(rl, 4.5 * scale);
  rx /= norm; ry /= norm;

  var pathAge = age - g.delay, life = g.life;
  u = clamp(pathAge / life, 0, 1);
  var throwEase = 1 - Math.pow(1 - u, 2.35);
  var fanEase = u * u * (3 - 2 * u);
  var along = (g.flow * (1 - Math.exp(-pathAge * 0.90)) + g.fan * fanEase) * scale;
  var roll = Math.sin(pathAge * 1.76 + g.phase) * g.curl * Math.pow(u, 1.16) * scale;
  var outward = g.reach * 1.54 * scale * throwEase;
  X[0] = anchor[0] + rx * outward + tx * along - ty * roll;
  X[1] = anchor[1] + ry * outward + ty * along + tx * roll;
 }

 function drawPaperMotes(p, seconds, atPoint) {
  if (!p || !p.c || typeof atPoint !== 'function' || !(seconds > 0) || !finite(seconds)) return;
  if (!(p.w > 0) || !(p.h > 0)) return;
  var intro = smooth(0, 1, seconds);
  if (!(intro > 0)) return;

  var c = p.c, compact = !!p.compact;
  var clusters = compact ? clustersCompact : clustersWide;
  var singles = compact ? singlesCompact : singlesWide;
  var cam = p.cam || {}, zoom = finite(cam.k) && cam.k > 0 ? cam.k : 1;
  var motionScale = clamp(zoom, 0.64, 1.32) * (compact ? 0.61 : 1);
  var sizeScale = clamp(zoom, 0.76, 1.42) * (compact ? 1.21 : 1.46);
  var ink = p.ink || INK, accent = p.accent || BLUE;
  var w = p.w, h = p.h, X = [0, 0], T = [0, 0];

  c.save();
  try {
   c.lineCap = 'round';
   c.lineJoin = 'round';
   for (var bank = 0; bank < 2; bank++) {
    var puffs = bank === 0 ? clusters : singles;
    for (var i = 0; i < puffs.length; i++) {
     var q = puffs[i], age = (seconds + q.offset) % q.period;
     for (var j = 0; j < q.grains.length; j++) {
      var g = q.grains[j], ga = age - g.delay;
      if (!(ga > 0)) continue;
      var u = ga / g.life;
      if (!(u < 1)) continue;
      var alpha = g.alpha * intro * smooth(0, 0.16, u) * (1 - smooth(0.22, 1, u));
      if (!(alpha > 0.006)) continue;

      flight(q, g, age, u, atPoint, motionScale, X);
      var sx = X[0], sy = X[1];
      if (!finite(sx) || !finite(sy) || sx < -8 || sy < -8 || sx > w + 8 || sy > h + 8) continue;

      var size = g.size * sizeScale * (0.56 + 0.44 * smooth(0, 0.27, u)) * (1 - 0.17 * smooth(0.72, 1, u));
      var color = g.blue ? accent : ink;

      // A very short fibre on some leading grains: motion evidence, not a line.
      if (g.trail && u > 0.055 && u < 0.80) {
       flight(q, g, Math.max(g.delay, age - 0.036), u, atPoint, motionScale, T);
       if (finite(T[0]) && finite(T[1])) {
        c.strokeStyle = color;
        c.globalAlpha = alpha * 0.36;
        c.lineWidth = Math.max(0.36, size * 0.42);
        c.beginPath();
        c.moveTo(T[0], T[1]);
        c.lineTo(sx, sy);
        c.stroke();
       }
      }

      c.fillStyle = color;
      c.globalAlpha = alpha;
      if (g.round) {
       c.beginPath();
       c.arc(sx, sy, Math.max(0.26, size * 0.52 * g.width), 0, TAU);
       c.fill();
      } else {
       var gw = size * g.width, gh = size * g.height;
       c.fillRect(sx - gw * 0.5, sy - gh * 0.5, gw, gh);
      }
     }
    }
   }
  } finally {
   c.restore();
  }
 }

 return drawPaperMotes;})();


// The paper drawing is the front projection at angle zero. Each sample carries
// the original Y and an orthogonal depth, not a second, regularised sine wave.
const TURN_SECONDS=18;
function paperSample(x,b,z=0,dy=0,dz=0){
 const u=phase(x),u2=2*u,cu=cos(u),su=sin(u),mid=456+9.6*sin(u*1.5+.52)+6.6*cos(u*2.5-.54);
 const a=b?u-.073*sin(u2)+.09*su:u+.105*sin(u2)+.113*su;
 const R=b?-(128+14*cos(1.5*u)):135+10*sin(.94*u-1.9);
 const twist=b?37*cos(1.72*u-1.26)+12*sin(2.81*u):39*cos(1.42*u+.53)+17*cos(3*u-1.7);
 const grain=b?-17*sin(2.3*u+.36):20*cos(2.41*u-.7);
 const depth=R*cos(a)+(twist*z+grain*(z*z-.065))*(1-.65*Math.exp(-(((x-800)/93)**2)))+dz;
 // One common, strictly increasing axial projection for both strands. It gives
 // a shallow oblique view without swapping the order of the recall markers.
 const edge=clamp(Math.min(x,1600-x)/175,0,1),angle=u+.33,front=b?-1:1;
 return {x,mid,y:traceY(x,b,z)-mid+dy,depth,xc:15*cu*edge,xs:15*su*edge,
         side:.3+.7*edge,litC:front*.24*sin(angle),litS:-front*.24*cos(angle)};
}
const rollX=(q,cs,sn)=>q.x+q.xc*(cs-1)+q.xs*sn;
const rollY=(q,cs,sn)=>q.mid+q.y*cs+q.depth*sn;
function prepareInk(){
 const hairs=[],dust=[];
 for(let b=0;b<2;b++){
  const rnd=random(1539+b);
  for(const [i,z] of [-1.39,-1.16,-.98,-.64,-.17,.34,.78,1.04,1.23,0].entries()){
   const alpha=[.18,.11,.32,.17,.26,.18,.19,.36,.1,b?.5:.78][i];
   const points=[];
   for(let x=0;x<=1600;x+=4)points.push(paperSample(x,b,z));
   hairs.push({alpha,points,weight:i===9?.88:.62});
  }
  function grain(x,z,dy,r,opacity){
   if(x<0||x>1600)return;
   const q=paperSample(x,b,z,dy,dy*sin(x*.07));
   q.weight=r*1.77;q.gain=opacity*q.side;dust.push(q);
  }
  for(let j=0;j<32;j++)for(let a=-32;a<=1632;a+=3.55){
   const z=j*2/31-1,x=a+(j%2)*1.76+z*(9+14*cos(phase(a)*2.6+b))+(rnd()-.5)*.4;
   const k=.5+.5*cos(phase(x)*1.8+z*2.35+b);
   const v=(.5+.48*k)*(1-.76*abs(z)**3)*(.78+.36*rnd());
   grain(x,z,(rnd()-.5)*.72,.43+.38*k+.1*rnd(),v);
  }
  for(let i=0;i<2550;i++){
   const x=rnd()*1600,v=.2+.5*rnd();grain(x,2.28*rnd()-1.14,(rnd()+rnd()-1)*14,.3+.4*rnd(),v);
  }
 }
 // Reuse alpha buckets instead of changing canvas state for every ink speck.
 const bins=Array.from({length:18},()=>({n:0,data:new Float32Array(3*dust.length)}));
 return {hairs,dust,bins};
}
let paperInk;
function rollInk(p){
 const {c,cs,sn,cam,w,h}=p,{hairs,dust,bins}=paperInk;
 const fade=activeZone>=0||s.panel?.zone!=null?.58:1;
 c.save();c.translate(w/2+cam.x,h/2+cam.y);c.scale(cam.k,cam.k);c.translate(-w/2,-h/2);c.transform(...p.matrix);
 c.strokeStyle=p.ink;c.fillStyle=p.ink;c.lineJoin='round';
 const scale=clamp(1/Math.sqrt(abs(p.matrix[0]*p.matrix[3]-p.matrix[2]*p.matrix[1])),.85,1.8);
 for(const {points,weight,alpha} of hairs){
  
  c.lineWidth=weight*scale;
  for(let j=0;j<points.length-1;j+=16){
   let q=points[j];c.globalAlpha=fade*alpha*q.side*(.68+q.litC*cs+q.litS*sn);
   c.beginPath();c.moveTo(rollX(q,cs,sn),rollY(q,cs,sn));
   for(let k=j+1;k<=j+16;k++){q=points[k];c.lineTo(rollX(q,cs,sn),rollY(q,cs,sn))}
   c.stroke();
  }
 }
 for(const bin of bins)bin.n=0;
 const mag=scale**.48;
 for(let j=0;j<dust.length;j++){
  const q=dust[j],v=q.gain*(.68+q.litC*cs+q.litS*sn),bin=bins[Math.min(17,(18*v)|0)],n=bin.n,d=bin.data;
  const size=q.weight*mag;d[n]=rollX(q,cs,sn)-size*.5;d[n+1]=rollY(q,cs,sn)-size*.5;d[n+2]=size;bin.n=n+3;
 }
 for(let j=0;j<bins.length;j++){
  const {n,data}=bins[j];c.globalAlpha=fade*(j+.5)/18;
  for(let i=0;i<n;i+=3)c.fillRect(data[i],data[i+1],data[i+2],data[i+2]);
 }
 c.restore();
}

function positionAtlas(){
 const p=plane,{w,h,compact}=p;
 if(!paperInk)paperInk=prepareInk();
 for(const q of atlasDots.values())if(!q.material){
  // Keep the exact 3.0 distribution, even for filtered records and temporary notes.
  const dy=q.y-traceY(q.x,q.b);
  q.material=paperSample(q.x,q.b,0,dy,24*sin(q.x*2.117)+dy*.31);
 }
 for(const [i,item] of p.hubs.entries()){
  const {el,label}=item;label.hidden=false;el.hidden=false;
  item.r=el.offsetWidth/2;item.w=label.offsetWidth;item.h=label.offsetHeight;
  item.edge=i===s.focus?item.r*1.42:item.r+4;
  item.zero=traceY(hubDef[i][0],hubDef[i][1]);
 }
 const top=compact?Math.min(106,h*.26):0,span=compact?h-top-30:h;
 const sideSpace=Math.min(...p.hubs.map(m=>w*.5-m.w-m.edge-19));
 const sx=clamp(sideSpace/160,.105,Math.min(.81,w/880));
 const sy=h/729*clamp((h-120)/280,.65,1);
 p.matrix=compact?[0,span/1600,sx,0,w*.5-456*sx,top]:[w/1600,0,0,sy,0,h*(373/729)-456*sy+Math.max(0,(365-h)*.095)];
 const [a,b,c,d,e,f]=p.matrix;
 p.world=(x,y)=>[a*x+c*y+e,b*x+d*y+f];
 p.screen=q=>project(p,...p.world(rollX(q,p.cs,p.sn),rollY(q,p.cs,p.sn)));
 p.atPoint=(x,branch,z=0)=>p.screen(paperSample(x,branch,z));
 p.labelLeft=rectFor($('#title')).right+12;
 p.labelRight=rectFor($('#viewtools')).left-12;
 p.axis=compact?[156,369,562,800,1229,1036,1444]:hubDef.map(d=>d[0]);
 
}
// Evaluate actual screen-space rectangles after zoom. Keep the original paper
// anchor when clear, otherwise try the nearby gaps before using an edge lane.
function seatCaption(w,h,q,idealX,idealY,obstacles){
 const hw=q.w/2,hh=q.h/2,margin=7,dx=hw+q.edge+12,dy=hh+q.edge+12
 let best=null,score=Infinity
 const offer=(x,y)=>{
   x=clamp(x,hw+margin,Math.max(hw+margin,w-hw-margin));y=clamp(y,hh+margin,Math.max(hh+margin,h-hh-margin))
   let cost=hypot(x-idealX,y-idealY)+.18*hypot(x-q.x,y-q.y)
   if(cost>=score)return
   for(const b of obstacles){
     const ox=hw+b.w/2+margin-abs(b.x-x),oy=hh+b.h/2+margin-abs(b.y-y)
     if(ox>0&&oy>0)cost+=2000+ox*oy*(b.fixed?4:1)
     if(cost>=score)return
   }
   score=cost;best={x,y}
 }
 offer(idealX,idealY)
 if(score<1000)return best
 for(const side of [1,-1])for(const d of [0,1,-1,2,-2]){
   offer(q.x+side*dx,q.y+d*(q.h+10));offer(q.x+d*(hw+10),q.y+side*dy)
   offer(idealX,idealY+d*(q.h+10))
 }
 if(score>=1000)for(let y=hh+margin;y<h;y+=Math.max(10,hh)){
   offer(hw+margin,y);offer(w-hw-margin,y);offer(q.x,y)
 }
 return best
}
function movePaperLabels(p){
 const {w,h,compact,cam}=p,ident=cam.k===1&&!cam.x&&!cam.y;
 const u=p.axis.slice(),all=p.hubs;
 // Pairs are only 26 and 56 drawing units apart in the original. Near a
 // crossing, slide the two pins gently apart *on* their strands, then return.
 if(!compact){
  for(const [i,j] of [[1,2],[5,4]]){
   const [x1,y1]=p.atPoint(u[i],hubDef[i][1]),[x2,y2]=p.atPoint(u[j],hubDef[j][1]);
   const gap=all[i].edge+all[j].edge+14,delta=abs(y1-y2);
   const m=clamp((gap*2.7-delta)/(gap*1.45),0,1),du=Math.max(0,gap-(x2-x1))*.57*1600/(w*cam.k)*m*m*(3-2*m);
   u[i]-=du;u[j]+=du;
  }
 }
 const obstacles=p.fieldEdges.map(b=>({...b,fixed:true}))
 for(const [i,q] of all.entries()){
  const [x,y]=p.atPoint(u[i],hubDef[i][1]),{el,edge}=q;
  q.u=u[i];q.x=x;q.y=y;
  q.hidden=x+q.r<0||x-q.r>w||y+q.r<0||y-q.r>h
  el.hidden=q.hidden
  if(!q.hidden)obstacles.push({x,y,w:edge*2,h:edge*2,fixed:true})
  el.style.left=x.toFixed(2)+'px';el.style.top=y.toFixed(2)+'px';
  // A thin dial on the selected workspace turns; the glyph and type stay upright.
  el.style.setProperty('--turn',p.theta+'rad');
 }
 for(const [i,q] of all.entries()){
  const [home,b,tx,ty,sign,lean]=hubDef[i],{x,y,label,edge}=q;
  if(!s.labels||q.hidden){label.hidden=true;q.leader=null;continue}
  const hw=q.w/2,hh=q.h/2;
  let lx,ly,leader;
  if(compact){
   const side=[-1,1,-1,1,1,-1,-1][i];
   lx=w*.5+side*(w*.46-hw-4)+(x-w*.5)*.22;
   lx=clamp(lx,hw+6,w-hw-6);ly=y+side*6;
   const ex=lx-side*(hw+4),sx=x+side*edge;
   leader=[[sx,y],[ex-side*6,y],[ex,ly]];
  }else{
   const sep=clamp(8*h/729,4,12),ax=x-home*w/1600,ay=y-p.world(home,q.zero)[1];
   const edgeZone=i===0||i===6,central=i===3;
   lx=tx*w/1600+ax;
   lx=clamp(lx,(sign<0?p.labelLeft:10)+hw,(sign<0?p.labelRight:w-10)-hw);
   const base=(ty-14-83)*h/729;
   // The captions travel in the same direction as their pins, with a shorter
   // throw. The wire absorbs the difference, leaving the reading line level.
   const travel=central?.63:edgeZone?.65:.285;
   ly=base+travel*ay;
   const other=p.atPoint(u[i],1-b)[1];
   const near=sign>0?Math.max(y,other):Math.min(y,other);
   const limit=near+sign*(hh+sep+edge+8);
   ly=sign>0?Math.max(ly,limit):Math.min(ly,limit);
   const bottom=h-(edgeZone?Math.max(32,h*.09):Math.max(12,h*.045))-hh-3;
   ly=clamp(ly,hh+8,bottom);
   const ey=ly-sign*(hh+sep),ex=lx+lean*hw;
   const dx=Math.min(abs(ex-x),Math.max(0,abs(ey-y)-edge-4));
   leader=[[x,y+sign*edge],[x,ey-sign*dx],[ex,ey],[lx+(lean?-lean:1)*hw,ey]];
   if(!lean)leader.push([lx-hw,ey]);
  }
  if(!ident&&!compact){lx=x+lean*(hw+12);ly=y+sign*(edge+hh+clamp(h*.1,28,95))}
  const seat=seatCaption(w,h,q,lx,ly,obstacles)
  if(!ident||seat.x!==lx||seat.y!==ly){
    lx=seat.x;ly=seat.y
    const dx=lx-x,dy=ly-y,dist=Math.max(hypot(dx,dy),1)
    const k=1/Math.max(abs(dx)/(hw+4),abs(dy)/(hh+4),1)
    const ex=lx-dx*k,ey=ly-dy*k
    leader=[[x+dx*edge/dist,y+dy*edge/dist],[(x+ex)/2,(y+ey)/2],[ex,ey]]
  }
  obstacles.push({x:lx,y:ly,w:q.w+6,h:q.h+6})
  q.leader=leader;q.lx=lx;q.ly=ly;label.hidden=false;label.style.left=lx.toFixed(2)+'px';label.style.top=ly.toFixed(2)+'px';
 }
}
// Keep a recalled point clickable as its strand crosses a button. Each marker
// has a small corridor bounded by the midpoints to its two neighbours. Within
// that corridor choose the closest free position, favouring continuity, and
// keep the true position as the other endpoint of a fine registration line.
function settleMarks(p,round){
 if(p.arranged!==round||p.arrangedPick!==s.selected){
  p.arranged=round;p.arrangedPick=s.selected;p.anchors=new Map();
 }
 if(!p.points.length)return [];
 const marks=p.points.slice().sort((a,b)=>a.u-b.u);
 const vertical=p.compact,A=vertical?'y':'x',B=vertical?'x':'y',size=vertical?p.w:p.h;
 const axes=marks.map(q=>q[A]),placed=[];
 const obstacles=p.hubs.map(h=>({a:h[A],b:h[B],r:h.edge+1}));
 for(const h of p.hubs)if(h.leader)obstacles.push({a:vertical?h.ly:h.lx,b:vertical?h.lx:h.ly,half:(vertical?h.h:h.w)/2+8,deep:(vertical?h.w:h.h)/2+8});
 for(const [i,q] of marks.entries()){
  const a0=q[A],b0=q[B],radius=Math.max(9,q.radius+6),id=q.r.id;
  if(a0<0||a0>(vertical?p.h:p.w)||b0<0||b0>size)continue;
  const before=i?(a0-axes[i-1])*.49:44,after=i+1<axes.length?(axes[i+1]-a0)*.49:44;
  const prev=p.anchors.get(id),bias=prev&&abs(p.theta-prev.t)<.18?.56:0;
  const aimA=bias?prev.a*bias:0,aimB=bias?prev.b*bias:0;
  let best=Infinity,za=a0,zb=b0;
  function tryAxis(a){
   const dx=a-a0-aimA,penalty=1.32*dx*dx;
   if(penalty>=best)return;
   const blocks=[];
   for(const o of obstacles){
    const gap=abs(a-o.a),r=o.r+radius;
    if(o.half?gap>=o.half+radius:gap>=r)continue;
    const d=o.half?o.deep+radius:Math.sqrt(r*r-gap*gap);
    blocks.push([o.b-d-.1,o.b+d+.1]);
   }
   function consider(b){
    if(b<radius||b>size-radius)return;
    const dy=b-b0-aimB,score=penalty+dy*dy;
    if(score>=best||blocks.some(v=>b>v[0]&&b<v[1]))return;
    best=score;za=a;zb=b;
   }
   consider(b0+aimB);for(const [lo,hi] of blocks){consider(lo);consider(hi)}
  }
  tryAxis(a0);
  if(best>.04){
   if(aimA)tryAxis(a0+clamp(aimA,-before,after));
   for(let k=1;k<=40&&k<=Math.max(before,after);k+=2){if(k<=before)tryAxis(a0-k);if(k<=after)tryAxis(a0+k)}
  }
  p.anchors.set(id,{a:za-a0,b:zb-b0,t:p.theta});
  if(hypot(za-a0,zb-b0)>1){q.root=[q.x,q.y];q[A]=za;q[B]=zb}
  obstacles.push({a:q[A],b:q[B],r:radius-1});placed.push(q);
 }
 return placed;
}

function drawAtlas(p){
 const {c,w,cam,compact}=p;
 p.theta=TAU*t/TURN_SECONDS;p.cs=cos(p.theta);p.sn=sin(p.theta);
 movePaperLabels(p);rollInk(p);
 if(s.scatter&&s.speed)drawPaperMotes(p,t,p.atPoint);
 for(const [i,q] of p.hubs.entries()){
  if(!q.leader)continue;
  const hot=i===s.focus||activeZone===i,col=hot?p.accent:q.count?'#51544e':'#858881';
  line(c,q.leader,col,hot?1.35:.85);const [x,y]=q.leader[2],r=hot?2.1:1.45;
  c.fillStyle=col;c.fillRect(x-r,y-r,r*2,r*2);
 }
 placePaperPoints(p);
}
function paint(){
 const p=plane;if(!p)return;const {c,w,h}=p;c.clearRect(0,0,w,h);
 if(p.orbit)drawOrbits(p);else{drawAtlas(p);drawAtlasSelection(p)}
 dirty=false;
}
function hitAt(x,y){let best=null,min=plane.compact?13:9;
 if(!plane.orbit){
  const hits=atlasRecall.lit;
  for(const q of plane.points)if(q.base||hits.includes(q.r.id)||s.selected===q.r.id){
   const d=hypot(x-q.x,y-q.y);if(d<min){best=q;min=d}
  }
  return best;
 }
 return satelliteAt(plane,x,y,min);
}
function clearHover(){hovered=null;tip.hidden=true;tipKey='';if(plane){plane.pointer=null;plane.el.style.cursor=''}invalidate()}
function showTip(q){
 const p=plane,r=q.r,rect=rectFor(p.el);hovered=r.id;invalidate();
 if(tipKey!==r.id){tip.innerHTML=`<small>${r.code}　${r.date}　${p.orbit?bands[bandOf(r,s.horizon)]+' · '+round(rate(r,s.horizon))+'%':zones[r.zone][0]} / ${kinds[r.type]}</small><b>${esc(r.title)}</b>`;tipKey=r.id}
 tip.hidden=false;tip.style.left=clamp(rect.left+q.x+14,8,innerWidth-tip.offsetWidth-8)+'px';
 let y=rect.top+q.y-tip.offsetHeight-14;tip.style.top=clamp(y>8?y:rect.top+q.y+14,8,innerHeight-tip.offsetHeight-8)+'px';
}
function refreshRecallHover(){
 if(!plane||hovered==null)return
 const q=Array.isArray(plane.points)?plane.points.find(point=>point.r.id===hovered):null
 if(!q||q.hidden||q.veiled){clearHover();return}
 showTip(q)
}
function adjustCamera(){const p=plane;if(!p)return;const {cam:a,w,h}=p;
 a.x=clamp(a.x,-w*(a.k*.5-.12),w*(a.k*.5-.12));a.y=clamp(a.y,-h*(a.k*.5-.12),h*(a.k*.5-.12));
 clearHover();if(!p.orbit)positionAtlas();$('#mid .n').textContent=round(a.k*100)+'%';paint();
}
function zoom(delta,x=plane?.w/2,y=plane?.h/2){if(!plane)return;const {cam:a,w,h}=plane,k=clamp(a.k*1.2**delta,.72,4.5),f=k/a.k;
 a.x=(x-w/2)*(1-f)+a.x*f;a.y=(y-h/2)*(1-f)+a.y*f;a.k=k;adjustCamera();
}
function bindPlane(p){
 const el=p.el,touches=new Map(),pos=e=>{const box=rectFor(el);return {x:localX(e)-box.left,y:localY(e)-box.top}};
 function pinch(){const [a,b]=[...touches.values()];return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,d:hypot(a.x-b.x,a.y-b.y)}}
 // Touch taps are resolved from the upstream pointer events. Cancel only the may-be compat click on touchend, never a mouse click.
 el.ontouchend=e=>{const g=p.drag;if(e.cancelable&&(!g||!g.moved))e.preventDefault()};
 el.onpointerdown=e=>{if(e.button!==0)return;hideMenu();const {x,y}=pos(e);el.setPointerCapture(e.pointerId);touches.set(e.pointerId,{x,y});
  if(touches.size>1){p.drag={pinch:pinch(),moved:true};return}
  const id=hitAt(x,y)?.r.id,turn=p.orbit&&insideGlobe(p,x,y);
  p.drag={x,y,bx:p.cam.x,by:p.cam.y,moved:false,id,turn,shift:s.orbitShift||0};tip.hidden=true;
 };
 el.onpointermove=e=>{
  const {x,y}=pos(e);if(touches.has(e.pointerId))touches.set(e.pointerId,{x,y});
  if(p.drag){const g=p.drag;
   if(g.pinch){if(touches.size===2){const now=pinch();if(g.pinch.d>0&&now.d>0)zoom(Math.log(now.d/g.pinch.d)/Math.log(1.2),now.x,now.y);g.pinch=now}return}
   if(hypot(x-g.x,y-g.y)>5)g.moved=true;
   if(g.moved&&g.turn){s.orbitShift=g.shift-((x-g.x)-.36*(y-g.y))*3.1/p.globe.radius;clearHover();paint();return}
   if(g.moved){p.cam.x=g.bx+x-g.x;p.cam.y=g.by+y-g.y;adjustCamera()}return;
  }
  if(e.pointerType==='touch')return;const target=hitAt(x,y);if(!p.orbit&&(target?.r.id??null)===hovered)return;if(!target)clearHover();else{showTip(target);el.style.cursor='pointer'}p.pointer={x,y};invalidate();
 };
 el.onpointerup=e=>{const g=p.drag;touches.delete(e.pointerId);if(!touches.size){p.drag=null;invalidate()}if(!g||g.moved)return;clearHover();
  if(g.id)detail(g.id,shown);
  else if(g.turn)action('archive');
  else if(s.selected){s.selected=0;floatLabel();if(p.orbit)orbitPick();invalidate()}
 };
 el.onpointercancel=()=>{touches.clear();p.drag=null;clearHover()};el.onpointerleave=()=>{if(!p.drag)clearHover()};
 el.onwheel=e=>{if(e.ctrlKey||!e.shiftKey){e.preventDefault();const {x,y}=pos(e);zoom(-Math.sign(e.deltaY)*.6,x,y)}},{passive:false};
 el.onkeydown=e=>{
   if(!shown.length)return;
   if(e.key.startsWith('Arrow')){
    e.preventDefault();
    const rows=p.orbit?shown.filter(r=>p.points.some(q=>q.r===r&&!q.hidden&&!q.veiled)):shown;
    if(!rows.length)return;
    const j=rows.indexOf(rec(s.selected)),k=e.key==='ArrowLeft'||e.key==='ArrowUp'?-1:1;
    const r=rows[j<0?0:(j+k+rows.length)%rows.length];s.selected=r.id;floatLabel();if(p.orbit)orbitPick();
    ensurePoint(r);const q=p.points.find(a=>a.r===r);if(q)showTip(q);
   }else if(e.key==='Enter'&&s.selected)detail(s.selected,shown);
  };
}
function ensurePoint(r,center=false){if(!plane)return;if(plane.orbit)revealSatellite(plane,r);if(!plane.orbit&&s.selected===r.id&&!plane.points.some(q=>q.r===r))placePaperPoints(plane);const q=plane.points.find(q=>q.r.id===r.id);if(!q)return;
 if(center||q.x<30||q.x>plane.w-30||q.y<30||q.y>plane.h-30){const {cam:a,w,h}=plane;a.x+=w/2-q.x;a.y+=h/2-q.y;adjustCamera()}invalidate();
}
/* Classic 3.11 · 星线定格. Distances are in planet radii. No shared tracks. */
// One local clock per inspected record. The sheet owns the hold, not the
// selected ID (selection may legitimately survive closing a sheet).
const orbitTiming=new Map();
let heldStar=null;
function orbitDetail(d=s.panel){return !!plane?.orbit&&d?.type==='detail'}
function orbitCaption(){
 if(!orbitDetail())return;
 const tr=s.trace,where=tr?'检索进度 '+pad(tr.step)+' / '+pad(tr.matches.length):'MEMORY RECORD';
 $('.shHead .en',sheet).textContent=where+'　·　星点定格';
}
function placeInspector(){
 // Read the actual main bounds: immersive mode and landscape use different bars.
 const main=rectFor($('main')),gap=clamp(main.height*.025,6,20);
 sheet.style.setProperty('--orbit-top',main.top+gap+'px');
 sheet.style.setProperty('--orbit-bottom',innerHeight-main.bottom+gap+'px');
 sheet.style.setProperty('--orbit-canvas-end',rectFor(plane.el).bottom+4+'px');
 orbitCaption();
}
function releaseStar(){
 if(!heldStar)return;
 const h=heldStar;heldStar=null;
 // Pausing takes time out of this flight only. Do not catch up to the globe
 // on release, and never reconstruct a wake from the time spent at rest.
 orbitTiming.set(h.id,{delay:t+(s.orbitShift||0)-h.clock,since:t});
 const seat=plane?.seats?.get(h.id);
 if(seat&&seat.radius!==h.worldRadius){seat.from=h.worldRadius;seat.since=t}
 if(plane)plane.selectionKey=null;
}
function syncHeldStar(p){
 const id=orbitDetail()?s.panel.id:0;
 if((heldStar?.id||0)===id)return;
 releaseStar();
 if(!id)return;
 // Freeze the last rendered pose, including the small screen correction
 // applied at a crossing. Reprojection on resize still uses the same phase.
 const q=p.points.find(q=>q.r.id===id&&!q.hidden&&!q.veiled);
 if(!q)return;
 heldStar={id,clock:q.clock,worldRadius:q.worldRadius,dx:q.dx||0,dy:q.dy||0};
 p.selectionKey=null;
}
function starTime(r,clock){
 const frozen=heldStar?.id===r.id,prior=orbitTiming.get(r.id);
 return {frozen,clock:frozen?heldStar.clock:clock-(prior?.delay||0),
  tailAge:frozen?0:prior?Math.max(0,t-prior.since):Infinity};
}

// Links refer to this frame's final projected objects, never saved screen
// coordinates. Depth sorting, overlap relief and changes of focus are harmless.
function linkHits(p){
 p.links=[];
 if(!s.trace)return;
 const hits=p.points.filter(q=>q.lit).sort((a,b)=>a.rank-b.rank);
 for(let i=1;i<hits.length;i++)p.links.push({a:hits[i-1],b:hits[i]});
}
function drawThreads(p,v){
 if(!p.links.length)return;
 const c=p.c;
 c.save();c.lineCap='round';c.strokeStyle=p.accent;
 c.lineWidth=clamp(.91*v.f,.88,1.12);
 for(const {a,b} of p.links){
  // Draw the entire segment immediately, including while the next hit arrives.
  // The short pass of darker ink is additive; no dashed or clipped segments.
  const anchor=a.frozen||b.frozen;
  c.globalAlpha=anchor?.74:.49;
  c.beginPath();c.moveTo(a.x,a.y);c.lineTo(b.x,b.y);c.stroke();
  if(!b.current||!s.trace.running||!s.speed)continue;
  const u=clamp((performance.now()-stepAt)/Math.min(340,.75*stepMs()),0,1);
  if(u<=0||u>=1)continue;
  c.globalAlpha=.54*sin(PI*u);
  c.beginPath();c.moveTo(a.x,a.y);c.lineTo(a.x+(b.x-a.x)*u,a.y+(b.y-a.y)*u);c.stroke();
 }
 c.restore();
}
function drawAnchor(c,x,y,r,f,color){
 // Tiny registration marks distinguish a held point without using a new hue.
 const d=r+3.65*f+2.3,l=clamp(2.8*f,2.25,4);
 c.save();c.globalAlpha=.92;c.strokeStyle=color;c.lineWidth=1.2;c.beginPath();
 for(const sign of [-1,1]){
  c.moveTo(x+sign*d,y);c.lineTo(x+sign*(d+l),y);
  c.moveTo(x,y+sign*d);c.lineTo(x,y+sign*(d+l));
 }
 c.stroke();c.restore();
}
const coreCap=8;
function groupBands(rows){const out=bands.map(()=>[]);for(const r of rows)out[bandOf(r,s.horizon)].push(r);return out}
function insideGlobe(p,x,y){const g=p.globe;return !!g&&hypot(x-g.x,y-g.y)<=g.radius}
function satelliteAt(p,x,y,max){
 let best=null,dist=max;
 for(const q of p.points){
  if(q.hidden||q.veiled)continue;
  const d=hypot(x-q.x,y-q.y);
  if(d<dist-.01||best&&abs(d-dist)<=.01&&q.z>best.z){best=q;dist=d}
 }
 return best;
}
// The same retention value as the inspector. Dates only break ties after
// retention has reached zero. An ID's flight never depends on its neighbours.
function distanceFor(r,day){
 return 1.38+1.61*(1-rate(r,day)/100)+.19*clamp((r.age+day-130)/80,0,1);
}
function flightFor(r){
 const rnd=random(Math.imul(r.id,0x9e3779b1)^0x6c8e9cf5);
 const a=TAU*rnd(),b=TAU*rnd(),c=TAU*rnd(),d=TAU*rnd();
 const period=18+10*rnd()+10*(1-rate(r,0)/100);
 return {r,a,b,c,d,omega:(rnd()<.39?-1:1)*TAU/period,
  sway:.34+.18*rnd(),lift:.18+.18*rnd(),twist:.51+.26*rnd(),span:.84+.31*rnd()};
}
// Independent slowly precessing inclinations, speed changes and counter-rotation.
// Sampling the same function at earlier times gives a true wake even in reverse.
function flightAngle(o,time){
 const u=o.omega*time;
 return o.a+u+.23*sin(o.b+o.sway*time)+.094*sin(o.c+o.twist*time)+.13*sin(o.d+u*.713);
}
function flightAt(v,o,r,time){
 const angle=flightAngle(o,time),ca=cos(angle),sa=sin(angle);
 const lat=o.span*(.47*sin(o.d+time*o.lift)+.21*sin(o.b+time*o.sway)+.095*cos(o.c+time*o.twist));
 const z=r*sin(lat),edge=1/hypot(ca/v.rx,sa/v.ry);
 // Compress the outer sky (not the planet) to fit a wide or a tall sheet.
 // Depth changes the foreshortening; even a rear hit clears the sphere's rim.
 const radial=(r-1.18)/2,projected=1.18+(edge-1.18)*radial*cos(lat)*(1+.036*sin(lat));
 return {x:v.cx+v.R*ca*projected,y:v.cy+v.R*sa*projected,z,angle};
}
function cometView(p){
 const {w,h,cam,compact}=p,k=cam.k;
 const [cx,cy]=project(p,w*(compact?.5:.548),h*(compact?.505:.532));
 const R=Math.max(1,Math.min(w*(compact?.141:.128),h*(compact?.229:.222))*k);
 const f=clamp(R/k/128,.72,1.55)*Math.sqrt(k);
 const rx=Math.min(3.34,(compact?.445:.422)*w*k/R),ry=Math.min(3.07,.411*h*k/R);
 p.globe={x:cx,y:cy,radius:R};return {cx,cy,R,f,rx,ry};
}
// Stable sample across the full age range. Within each stratum favour a
// well-spaced flight, not the first N records or a rotating carousel of IDs.
function flightSample(rows,n,slots){
 if(rows.length<=n)return rows.slice();
 const times=[0,2.7,6,9,13,18,25],out=[],taken=times.map(()=>[]);
 for(let i=0;i<n;i++){
  const lo=Math.floor(i*rows.length/n),hi=Math.floor((i+1)*rows.length/n);
  let best=lo,bestScore=-Infinity;
  for(let j=lo;j<hi;j++){
   const o=slots.get(rows[j].id);let score=-.05*abs((j-lo)/(hi-lo)-.5);
   for(let k=0;k<times.length;k++){
    const phi=flightAngle(o,times[k]);let gap=1;
    for(const a of taken[k])gap=Math.min(gap,1-cos(phi-a));
    score+=Math.min(.24,gap)*(k===0?4:k===1?1.8:1);
   }
   if(score>bestScore){bestScore=score;best=j}
  }
  const r=rows[best];out.push(r);
  times.forEach((time,k)=>taken[k].push(flightAngle(slots.get(r.id),time)));
 }
 return out;
}
function layoutBands(){
 const p=plane;
 p.groups=groupBands(shown);
 if(!p.slots){
  p.outerCap=p.w<500?8:10;
  p.ids=new Set(shown.map(r=>r.id));
  p.order=new Map(records.filter(r=>r.pinned).map((r,i)=>[r.id,i]));
  p.slots=new Map(shown.map(r=>[r.id,flightFor(r)]));
  p.example=flightSample(shown.filter(r=>!r.pinned),p.outerCap,p.slots);
 }
 for(const o of p.slots.values()){
  o.band=bandOf(o.r,s.horizon);o.radius=o.r.pinned?0:distanceFor(o.r,s.horizon);
 }
 p.selectionKey=null;invalidate();
}
// The full archive and search index are never sampled. A hidden ID gets a
// seat only when playback actually reaches it, never several steps early.
function displayRecords(p){
 const tr=s.trace,stars=[],outer=[];
 function add(r){
  if(!r||!p.ids.has(r.id))return;
  const list=r.pinned?stars:outer;
  if(list.length<(r.pinned?coreCap:p.outerCap)&&!list.includes(r))list.push(r);
 }
 if(tr){
  for(let i=Math.min(tr.keep,tr.step)-1;i>=0;i--)add(tr.matches[i].r);
  // Eight exterior hits can fill a phone. Show the current candidate as a
  // transient hollow cursor, never by dropping a hit or increasing the sample.
  if(!tr.only&&tr.step>tr.keep){
   const current=tr.matches[tr.step-1]?.r;
   if(current&&!current.pinned&&outer.length===p.outerCap&&p.ids.has(current.id)&&!outer.includes(current))outer.push(current);
   else add(current);
  }
 }
 if(heldStar&&!tr?.only&&p.ids.has(heldStar.id)){
  const r=rec(heldStar.id),list=r.pinned?stars:outer;
  if(!list.includes(r))list.push(r);
 }
 if(!tr?.only){
  if(!tr)add(rec(s.selected));for(const r of p.groups[0])add(r);


  for(const r of p.example)add(r);
 }
 stars.sort((a,b)=>p.order.get(a.id)-p.order.get(b.id));
 return {stars,outer};
}
function flightRadius(seat){
 if(!s.speed)return seat.radius;
 const u=clamp((t-seat.since)/.46,0,1);
 return seat.from+(seat.radius-seat.from)*u*u*(3-2*u);
}
function arrangeComets(p){
 const tr=s.trace,key=[s.selected,tr?.only,tr?.step].join(':');
 if(key===p.selectionKey)return;
 p.selectionKey=key;
 const {stars,outer}=displayRecords(p);p.core=stars;
 const old=p.seats;
 p.seats=new Map(outer.map(r=>{
  const o=p.slots.get(r.id),prior=old?.get(r.id);
  if(prior&&prior.radius===o.radius)return [r.id,prior];
  return [r.id,{r,o,radius:o.radius,from:prior?flightRadius(prior):o.radius,since:t}];
 }));
}
// Different latitudes prevent the six permanent records from bunching up
// as the sphere turns. Both hemispheres share the exact same projection.
const coreLayout=[
 [-.63,.355,2.49],[-.388,.615,.54],[-.14,.536,3.54],
 [ .117,.576,1.36],[.373,.596,-.38],[.624,.387,3.03],
 [-.49,.374,4.9],[.483,.449,1.91]
];
function coreProjection(v,clock){
 const spin=TAU*clock/42,ca=cos(.225),sa=sin(.225),tilt=.043,depth=Math.sqrt(1-tilt*tilt);
 return (h,r,a)=>{
  const x=r*cos(a+spin),u=r*sin(a+spin),y=h*depth+tilt*u,z=u*depth-tilt*h;
  return {x:v.cx+(x*ca-y*sa)*v.R,y:v.cy+(y*ca+x*sa)*v.R,z};
 };
}
function cometState(r){
 const tr=s.trace,rank=tr?.ranks.get(r.id)??-1,lit=rank>=0&&rank<tr.keep&&rank<tr.step;
 const chosen=r.id===s.selected||r.id===hovered,current=rank>=0&&rank===tr.step-1;
 return {rank,lit,current,chosen,hollow:current&&!lit};
}
function cometPoints(p,v,clock){
 syncHeldStar(p);arrangeComets(p);
 const tr=s.trace,points=[],focus=activeZone>=0?activeZone:s.panel?.band;
 const used=new Set();
 for(const r of p.core){
  let i=p.order.get(r.id)%coreLayout.length;
  while(used.has(i)&&used.size<coreLayout.length)i=(i+1)%coreLayout.length;
  used.add(i);
  const state=cometState(r),timing=starTime(r,clock),[h,rho,a]=coreLayout[i];
  const {x,y,z}=coreProjection(v,timing.clock)(h,rho,a),near=clamp(.5+z*.69,0,1);
  const hot=state.chosen||state.lit||state.current||focus===0;
  const alpha=hot?1:(.68+.32*near)*(tr?.46:focus>0?.42:1);
  const radius=Math.max(2.12,(2.76+.97*near+(hot?.46:0))*v.f);
  points.push({...state,...timing,r,x,y,z,internal:true,band:0,radius,worldRadius:hypot(h,rho),hidden:false,
   hot,alpha,near,color:state.lit?p.accent:p.ink});
 }
 for(const seat of p.seats.values()){
  const {r,o}=seat,band=o.band,timing=starTime(r,clock),state=cometState(r);
  const worldRadius=timing.frozen?heldStar.worldRadius:flightRadius(seat);
  const {x,y,z,angle}=flightAt(v,o,worldRadius,timing.clock),near=z/worldRadius;
  const radius=Math.max(1.74,(2.9-.43*(worldRadius-1.38)+(state.lit?.56:0))*v.f*(1+.2*near));
  const hot=state.chosen||state.lit||state.current||focus===band;
  const alpha=hot?1:tr?.27:focus>=0?.22:(.89+.14*near)*(1-.075*(worldRadius-1.38));
  points.push({...state,r,x,y,z,angle,worldRadius,radius,band,hidden:false,hot,alpha,internal:false,
   o,...timing,dx:timing.frozen?heldStar.dx:0,dy:timing.frozen?heldStar.dy:0,color:state.lit?p.accent:p.ink});
 }
 softenCrossings(points,v,p.points);
 p.points=points.sort((a,b)=>a.z-b.z);linkHits(p);
  if(p.pointer&&hovered&&!p.drag){
   const q=p.points.find(q=>q.r.id===hovered);
   if(!q||q.veiled||hypot(q.x-p.pointer.x,q.y-p.pointer.y)>(p.compact?15:11))clearHover();
  }
}
function revealSatellite(p,r){
 if(p.ids.has(r.id))cometPoints(p,cometView(p),t+(s.orbitShift||0));
}
// Solve nearby hits together. A ring squeezed between the globe and two
// neighbours can then slide out with them rather than jumping to the far side.
// The offset is screen-space only: dates, radii and flight phases never change.
function separateRings(hits,v,previous){
 if(!hits.length)return;
 const space=Math.max(16,18*v.f),rim=v.R+Math.max(9,10*v.f);
 for(const q of hits){
  if(q.frozen)continue;
  const old=previous.find(h=>h.r===q.r&&h.lit===q.lit&&(h.lit||h.current));
  const dt=old?abs(q.clock-old.clock):Infinity;
  if(dt<.25){const decay=Math.exp(-dt/.15);q.dx=old.dx*decay;q.dy=old.dy*decay}
 }
 for(let pass=0;pass<24;pass++){
  let overlap=0;
  for(let i=0;i<hits.length;i++){
   const a=hits[i];
   for(let j=0;j<i;j++){
    const b=hits[j],x=a.x+a.dx-b.x-b.dx,y=a.y+a.dy-b.y-b.dy,d=hypot(x,y);
    if(d>=space-.001)continue;
    const nx=d>.0001?x/d:-sin(a.angle),ny=d>.0001?y/d:cos(a.angle);
    const gap=space-d,share=a.frozen?0:b.frozen?1:a.hollow?.9:.5;
    a.dx+=nx*gap*share;a.dy+=ny*gap*share;
    b.dx-=nx*gap*(1-share);b.dy-=ny*gap*(1-share);
    overlap=Math.max(overlap,gap);
   }
  }
  for(const q of hits){
   if(q.frozen)continue;
   const x=q.x+q.dx-v.cx,y=q.y+q.dy-v.cy,d=hypot(x,y);
   if(d>=rim-.001)continue;
   q.dx+=x*(rim/d-1);q.dy+=y*(rim/d-1);overlap=Math.max(overlap,rim-d);
  }
  if(overlap<.001)break;
 }
 for(const q of hits){q.x+=q.dx;q.y+=q.dy}
}
// Only unrequested marks fade at a conjunction.
function softenCrossings(points,v,previous){
 const priority=q=>q.frozen?7:q.internal?6:q.lit?5:q.current?4:q.chosen?3:q.hot?2:0;
 const order=points.slice().sort((a,b)=>priority(b)-priority(a)||(a.lit&&b.lit?a.rank-b.rank:a.r.id-b.r.id));
 const fixed=order.filter(q=>!q.internal&&(q.frozen||q.lit||q.current)),gap=clamp(11*v.f,8,19);
 separateRings(fixed,v,previous);
 for(const q of order){
  if(q.internal||q.frozen||q.lit||q.current)continue;
  for(const a of fixed){
   const free=hypot(a.x-q.x,a.y-q.y)-q.radius-a.radius-(a.lit||a.current?4*v.f:0);
   if(free>=gap)continue;
   const u=clamp(free/gap,0,1);q.alpha*=u*u*(3-2*u);
   if(u<.43){q.veiled=true;break}
  }
  if(!q.veiled)fixed.push(q);
 }
}
// Re-sample past 3D positions, not an ellipse tangent. A ghost of the last
// second of motion is all that remains on the paper; there is no guide rail.
function cometRibbon(p,v,q){
 if(q.veiled||q.hollow||q.frozen||q.tailAge<=0)return;
 const c=p.c,n=26,weight=q.radius*(q.lit?.95:.79);
 const span=Math.min(q.tailAge,(q.lit?1.46:1.18)*(.88+.23*q.o.span));
 let prev=flightAt(v,q.o,q.worldRadius,q.clock-span);
 c.strokeStyle=c.fillStyle=q.color;
 for(let i=1;i<=n;i++){
  const f=i/n,d=flightAt(v,q.o,q.worldRadius,q.clock-(1-f)*span);
  d.x+=q.dx*f*f;d.y+=q.dy*f*f;
  const dx=d.x-prev.x,dy=d.y-prev.y,len=hypot(dx,dy)||1;
  c.lineWidth=Math.max(.38,weight*(.15+.85*f));c.globalAlpha=q.alpha*(.025+.78*f**1.6);
  c.beginPath();c.moveTo(prev.x,prev.y);c.lineTo(d.x,d.y);c.stroke();
  const size=Math.min(1.4,weight*.46),w=weight*(.72+.5*sin(f*PI));
  c.globalAlpha=q.alpha*f*.59;
  for(const dir of [-1,1])c.fillRect(d.x-dir*w*dy/len-size/2,d.y+dir*w*dx/len-size/2,size,size);
  prev=d;
 }
}
// A cutout of paper keeps a physical point distinct from the printed grain.
function orbitMark(p,v,q){
 const {c,paper}=p,{x,y,radius:r,color,alpha,internal,current,chosen,lit}=q;
 const ring=chosen||current||lit||(internal&&activeZone===0);
 c.globalAlpha=alpha;
 if(internal||ring){
  const pad=ring?3.65:1.86;
  dot(c,x,y,r+pad*v.f+.94,paper);
  dot(c,x,y,r+pad*v.f,null,ring?color:color+'69',ring?1.18:.76);
 }else dot(c,x,y,r+.88,paper);
 dot(c,x,y,r,q.hollow?paper:color,q.hollow?color:null,1.18);
 if(!internal&&!q.hollow&&r>=1.65)dot(c,x,y,r*.36,paper);
 if(q.frozen)drawAnchor(c,x,y,r,v.f,color);
  else if(current&&s.trace?.running&&s.speed){
  const u=clamp((performance.now()-stepAt)/stepMs(),0,1);
  c.globalAlpha=.85*(1-u);dot(c,x,y,r+(5+14*u)*v.f,null,color,1.15);
 }
}
function cometPass(p,v,front){
 const {c}=p;c.save();c.lineCap='round';
 const pass=p.points.filter(q=>!q.internal&&!q.hidden&&!q.veiled&&(q.z>=0)===front);
 for(const q of pass)if(!q.frozen&&q.tailAge>0)cometRibbon(p,v,q);
 for(const q of pass)orbitMark(p,v,q);
 c.restore();
}

// A spherical analogue of prepareInk(). Each strand consists of an etched
// hairline, neighbouring contours, staggered halftone rows and loose ink.
// Store XYZ once, not screen positions: every speck moves with the pins.
function makeShellInk(){
 const rnd=random(1539),threads=[],dust=[],rim=[];
 function strand(u,b,k){
  const lat=(u-.5)*PI;
  const phi=6.55*(u-.5)+.33*sin(2*PI*u+.32)+.26+b*PI;
  const w=.095+.47*(.5+.5*cos(3.88*PI*u-.67+b*.65));
  const a=phi+w*k+.135*k*k*sin(3*PI*u+b)+.098*b*sin(3*PI*u);
  const y=lat+.04*sin(2*lat)*k+.032*k*k*sin(6*lat);
  const r=cos(y);return {x:r*cos(a),y:sin(y),z:r*sin(a)};
 }
 for(let b=0;b<=1;b++){
  for(const [k,gain] of [[-1.38,.16],[-1.08,.25],[-.72,.24],[-.31,.29],[0,.75],[.44,.17],[.87,.32],[1.2,.16]]){
   const pts=Array.from({length:181},(_,i)=>strand(i/180,b,k));
   threads.push({pts,gain,lw:k===0?.81:.54});
  }
  for(let j=0;j<24;j++)for(let i=0;i<200;i++){
   const k=2*j/23-1,u=(i+.5*(j%2)+.085*(rnd()-.5))/200;
   const v=sin(PI*u),grain=.5+.5*cos(11.8*u+k*1.85+b*1.23);
   const pt=strand(u,b,k+.012*(rnd()-.5));
   pt.size=.65+.54*grain+.11*rnd();
   pt.gain=(.4+.51*grain)*(1-.72*abs(k)**3)*(.8+.35*rnd())*Math.min(1,3*v);
   dust.push(pt);
  }
  for(let i=0;i<850;i++){
   const u=rnd(),pt=strand(u,b,2.66*rnd()-1.33);
   pt.x+=(rnd()+rnd()-1)*.072;pt.z+=(rnd()+rnd()-1)*.072;
   pt.size=.5+.52*rnd();pt.gain=(.12+.42*rnd())*sin(u*PI);dust.push(pt);
  }
 }
 // The edge is formed by foreshortening. Keep the middle nearly unprinted.
 for(let i=0;i<8300;i++){
  const y=1-2*(i+.5)/8300,r=Math.sqrt(1-y*y),a=2.39996323*i+.012*(rnd()-.5);
  rim.push({x:r*cos(a),y,z:r*sin(a),size:.56+.6*rnd(),gain:.4+.57*rnd()});
 }
 const bins=Array.from({length:14},()=>({n:0,data:new Float32Array((dust.length+rim.length)*3)}));
 return {threads,dust,rim,bins};
}
let shellInk;
function inkSphere(p,v,clock){
 const {c}=p,{cx,cy,R,f}=v,{threads,dust,rim,bins}=shellInk??=makeShellInk();
 // Exact object-space rotation of coreProjection, applied to precomputed XYZ.
 const a=TAU*clock/42,cs=cos(a),sn=sin(a),tilt=.043,depth=Math.sqrt(1-tilt*tilt);
 const mag=clamp((R/135)**.71,.52,2.65),gain=clamp(R/97,.58,1.08);
 const fade=((activeZone>0||s.trace?.only) ? .46 : s.trace ? .63 : 1)*gain;
 c.save();c.translate(cx,cy);c.rotate(.225);
 c.beginPath();c.arc(0,0,R,0,TAU);c.clip();
 c.strokeStyle=c.fillStyle=p.ink;
 c.lineJoin='round';
 for(const {pts,lw,gain} of threads){
  c.lineWidth=lw*clamp(f,.78,2);
  for(let i=0;i<180;i+=10){
   c.beginPath();let z=0;
   for(let j=i;j<=i+10;j++){
    const q=pts[j],u=q.x*sn+q.z*cs;z+=u*depth-q.y*tilt;
    c.lineTo(R*(q.x*cs-q.z*sn),R*(q.y*depth+u*tilt));
   }
   c.globalAlpha=fade*gain*(.59+.39*z/11);c.stroke();
  }
 }
 for(const bin of bins)bin.n=0;
 for(const group of [rim,dust]){
  const edge=group===rim;
  for(let i=0;i<group.length;i++){
   const q=group[i],u=q.x*sn+q.z*cs,z=u*depth-q.y*tilt;
   const x=q.x*cs-q.z*sn,y=q.y*depth+u*tilt;
   const shade=edge?(.045+.63*(1-z*z)**6)*(.72+.26*y+.16*x):.55+.4*z;
   const bin=bins[Math.min(13,(14*q.gain*shade)|0)],n=bin.n,d=bin.data;
   const size=q.size*mag;d[n]=x*R-size*.5;d[n+1]=y*R-size*.5;d[n+2]=size;bin.n=n+3;
  }
 }
 for(let i=0;i<bins.length;i++){
  const {n,data}=bins[i];c.globalAlpha=fade*(i+.5)/14;
  for(let k=0;k<n;k+=3)c.fillRect(data[k],data[k+1],data[k+2],data[k+2]);
 }
 c.restore();
 c.save();c.globalAlpha=activeZone===0?.95:.54;
 dot(c,cx,cy,R,null,p.ink,activeZone===0?1.15:clamp(.72*f,.58,1.22));
 for(const q of p.points)if(q.internal)orbitMark(p,v,q);
 c.restore();
}

function drawOrbits(p){
 const clock=t+(s.orbitShift||0),v=cometView(p);
 cometPoints(p,v,clock);
 drawThreads(p,v);
 // A distant comet must not masquerade as another pinned point. Occlude
 // rear external objects only. The entire interior is still translucent.
 const c=p.c;c.save();c.beginPath();c.rect(0,0,p.w,p.h);
 c.moveTo(v.cx+v.R,v.cy);c.arc(v.cx,v.cy,v.R,0,TAU);c.clip('evenodd');
 cometPass(p,v,false);c.restore();inkSphere(p,v,clock);cometPass(p,v,true);
}

function orbit(){
 view.innerHTML=planeHTML('orbit-plane')+`<div class="scale">${ib('forecast','play','播放时间推演')}<div class="ruler"><input type="range" min="0" max="130" value="${s.horizon}" aria-label="向未来推演的天数"><div class="split">${[0,30,60,100,130].map(n=>btn('day:'+n,n?'+'+n:'今天')).join('')}</div></div><span id="dayval" class="n"></span>${btn('day:0','回到现在','outline')}</div><section class="side" aria-label="轨道数据"></section>`;
 openPlane(true);layoutBands();orbitSide();scaleUI();
  plane.el.setAttribute('aria-label','球内为常驻记忆，球外的记忆保留率越高，越靠近球体。命中点按召回顺序连线。点击星点定格并查看详情，关闭后继续，点击球内空白查看档案。拖动球体旋转，拖动背景平移，滚轮或双指缩放。方向键浏览，回车查看。');
 $('.ruler input').oninput=e=>setDay(Number(e.target.value));
}
function scaleUI(){
 $('#dayval').textContent=s.horizon?'D+'+s.horizon:'今天';const range=$('.ruler input');range.value=s.horizon;range.setAttribute('aria-valuetext',s.horizon?`未来 ${s.horizon} 天`:'今天');
 const control=$('.scale .icon');control.innerHTML=icon(s.auto?'pause':'play');control.title=s.auto?'暂停时间推演':'播放时间推演';control.setAttribute('aria-label',control.title);
 $$('.scale .ruler button').forEach(el=>el.classList.toggle('sel',el.dataset.a==='day:'+s.horizon));
}
function orbitSide(){
 if(s.trace){traceSide();return}
 const side=$('.side');side.innerHTML=`<div class="sheet-head split"><div><div class="en muted">${s.horizon?'PROJECTION':'LIFECYCLE'}</div><h2 class="section-title">${s.horizon?'未来推演':'保留分带'}</h2></div><span class="n">${ymd(-s.horizon)}</span></div><div class="scroll grow"><div id="bands">${bands.map((label,i)=>btn('band:'+i,`<span class="key">${pad(i+1)}</span><b>${label}</b><small>${bandNote[i]}</small><span class="n">${pad(plane.groups[i].length)}</span>${icon('right')}`,'band')).join('')}</div><p class="note">常驻在球内，保留率越高的卫星离球越近。<br>${s.horizon?'推演不影响常驻记忆，点球内空白查看档案。':'命中后依次连线。点星定格，关闭详情后继续。'}</p><div id="orbitPick"></div></div><div class="shFoot split">${btn('trace',icon('trace')+'检索轨迹','solid')}${btn('search','新检索'+icon('arrow'),'mini')}</div>`;
 $$('.band',side).forEach((el,i)=>{el.onpointerenter=()=>{activeZone=i;invalidate()};el.onpointerleave=()=>{activeZone=-1;invalidate()}});orbitPick();
}
function orbitPick(){const el=$('#orbitPick'),r=rec(s.selected);if(el)el.innerHTML=r?btn('picked',`<div class="grow"><small>${r.code}　${level(r,s.horizon)} · ${round(rate(r,s.horizon))}%</small><div class="ellipsis">${esc(r.title)}</div></div>${icon('right')}`,'entry current'):''}
function setDay(day,auto=false){
 if(s.page!==2)return;if(!auto)s.auto=false;
 const traceOn=!!s.trace,fromNow=!s.horizon;if(traceOn)s.trace=null;
 clearHover();s.horizon=clamp(round(day),0,130);if(s.horizon===130)s.auto=false;layoutBands();
 if(traceOn||fromNow!==!s.horizon){orbitSide();bars()}else{
  $$('#bands .n').forEach((el,i)=>el.textContent=pad(plane.groups[i].length));$('.side .sheet-head>.n').textContent=ymd(-s.horizon);
  const st=$('#stats>span:nth-child(3)');if(st)st.textContent=s.horizon?'推演 +'+s.horizon+' 天':'当前分布';orbitPick();
 }
 scaleUI();paint();
}
// Keyword matching and playback are entirely local. A saved round records the
// ranked subset, not an action that would touch the record's retention clock.
const examples=['对话','文档','人物','约定'];
const norm=v=>String(v).normalize('NFKC').toLowerCase().trim();
function lookup(query,rows){
 const words=[...new Set(norm(query).split(/[\s,，、]+/).filter(Boolean))];if(!words.length)return [];
 const matches=[];
 for(const r of rows){
  const fields=[[r.code,18,'编号'],[r.title,12,'标题'],[r.tags.join(' '),8,'标签'],[r.body,4,'正文'],[[r.date,kinds[r.type],zones[r.zone][0]].join(' '),2,'归档']];
  let score=0;const why=new Set();
  for(const word of words){const hit=fields.find(([v])=>norm(v).includes(word));if(!hit){score=0;break}score+=hit[1];why.add(hit[2])}
  if(score)matches.push({r,score,reason:[...why].join('、')});
 }
 return matches.sort((a,b)=>b.score-a.score||newest(a.r,b.r));
}

function runAtlasQuery(query){return runQuery(query,true)}
function showAtlasRound(round){
 const change=s.page!==0;
 closePanel(false);hideMenu();Object.assign(s,round.filter);
 s.trace=null;s.auto=false;s.selected=0;s.horizon=0;s.cams[0]=cam();s.page=0;
 atlasRecall.start(round);render(change);
}
// Preserve the provenance and order of real recall rounds. Search results are
// local suggestions, never evidence that a model has read a particular note.
let eventFingerprint='',lastRound=null,liveRounds=[]
function roundFromEvent(event){
  const found=[],seen=new Set()
  for(const id of event.ids){
    const r=bySource.get(id)
    if(r&&!seen.has(id)){seen.add(id);found.push({r,score:null,reason:'会话检索'})}
  }
  const when=new Date(event.at),clock=pad(when.getHours())+':'+pad(when.getMinutes())
  return {key:event.key,ids:Array.isArray(event.ids)?event.ids.slice():[],byId:true,query:clock+' · 第 '+event.turn+' 轮',matches:found,keep:found.length,
    total:records.length,filter:{kind:0,zone:-1,days:0},missing:found.length<event.ids.length}
}
function acceptEvents(events,notify){
  const fingerprint=JSON.stringify(events.map(e=>[e.key,e.ids]))
  if(fingerprint===eventFingerprint)return
  const previous=lastRound
  eventFingerprint=fingerprint
  liveRounds=events.slice(-8).reverse().map(roundFromEvent)
  lastRound=liveRounds[0]||null
  const personal=s.history.filter(it=>!it.byId)
  s.history=[...liveRounds.filter(it=>it.keep>0),...personal].slice(0,16)
  let playbackCleared=false
  if(atlasRecall.current?.byId&&!recallPlaybackStatus(atlasRecall.current,events).valid){atlasRecall.clear();playbackCleared=true}
  if(s.trace?.byId&&!recallPlaybackStatus(s.trace,events).valid){s.trace=null;playbackCleared=true}
  if(playbackCleared){
    if(s.page===2)render();else invalidate()
    if(s.panel?.type==='detail'&&rec(s.panel.id))paintPanel(false,false)
    refreshRecallHover()
  }
  if(notify&&s.panel?.type==='history')paintPanel(false,false)
  if(!notify)return
  if(!lastRound)return
  if(lastRound.missing)toast(mcText('atlasMore'))
  if(s.panel||s.menu||filtered()||s.auto||s.horizon||plane?.drag)return
  if(!lastRound.keep){
    if(atlasRecall.current?.byId){atlasRecall.clear();invalidate()}
    if(s.trace?.byId){s.trace=null;render()}
    return
  }
  if(recallPlaybackEqual(previous,lastRound))return
  if(s.page===0&&(!atlasRecall.current||atlasRecall.current.byId)){
    atlasRecall.start(lastRound);invalidate()
  }else if(s.page===2&&s.trace?.byId&&!s.trace.running)showRound(lastRound)
  else if(s.page===2&&!s.trace)toast('新一轮检索 · '+lastRound.keep+' 个命中，可点「检索轨迹」回放')
}
function defaultTrace(){
  if(s.page===2&&s.trace){closePanel(false);hideMenu();replay();invalidate();return}
  if(s.page===0&&atlasRecall.current&&!atlasRecall.current.byId){replayAtlas();return}
  const active=s.history.find(item=>!item.byId&&['kind','zone','days'].every(key=>item.filter[key]===s[key]))
  if(filtered()){
    if(active)return s.page===0?showAtlasRound(active):showRound(active)
    if(lastRound){
      const selected=new Set(shown),matches=lastRound.matches.filter(m=>selected.has(m.r))
      if(matches.length){
        const round={...lastRound,filter:{kind:s.kind,zone:s.zone,days:s.days},keep:matches.length,matches,total:shown.length}
        return s.page===0?showAtlasRound(round):showRound(round)
      }
    }
    toast('当前筛选内没有检索轨迹');return
  }
  if(lastRound?.keep){
    if(lastRound.missing)toast(mcText('atlasMore'))
    return s.page===0?showAtlasRound(lastRound):showRound(lastRound)
  }
  if(lastRound){toast(mcText(lastRound.missing?'atlasMore':'atlasNoHits'));return}
  if(active)return s.page===0?showAtlasRound(active):showRound(active)
  searchPanel();toast('还没有会话检索轨迹，可先按关键词搜索。')
}
function replayAtlas(){
  const a=atlasRecall.current
  if(a?.matches.slice(0,a.keep).some(m=>shown.includes(m.r))){atlasRecall.replay();closePanel(false);hideMenu();s.selected=0;s.cams[0]=cam();render()}
  else searchPanel()
}
function clearLocalHistory(){
  s.history=liveRounds.filter(it=>it.keep>0)
  if(!atlasRecall.current?.byId)atlasRecall.clear()
  if(!s.trace?.byId)s.trace=null
  closePanel();render();toast('本页搜索已清空，会话检索记录保留。')
}
// A single aggregate node, not an eighth lifespan zone. Its count never
// participates in atlas placement, hit ranking, or the memory total.
let failureReadAt=snapshot.now
function failureStamp(){
  if(snapshot.failureCount==null)return mcText('failRefreshHint')
  return mcText('failAsOf')+' '+new Date(failureReadAt).toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit',hour12:false})
}
function failureLabel(n){return [mcText('failTitle'),mcText('failSum')+' '+n,failureStamp(),mcText('failRefreshHint')].join(' · ')}
function failureNode(){
  const n=snapshot.failureCount==null?'—':pad(snapshot.failureCount)
  return btn('failures',icon('failures')+'<i class="mb-stem"></i><b>'+esc(mcText('failTitle'))+'</b>'+bar+
    '<span class="n mb-count">'+esc(n)+'</span><span class="mb-date">'+esc(mcText('failSum')+' · '+failureStamp())+'</span>',
    'mb-review-node',failureLabel(n))
}
function updateFailureCount(count){
  snapshot.failureCount=count
  if(count!=null)failureReadAt=Date.now()
  const pin=$('.mb-review-node'),value=count==null?'—':pad(count)
  if(pin){
    $('.mb-count',pin).textContent=value
    $('.mb-date',pin).textContent=mcText('failSum')+' · '+failureStamp()
    pin.title=failureLabel(value);pin.setAttribute('aria-label',pin.title)
    if(s.page===0&&plane)plane.fieldEdges=paperFieldEdges(plane)
  }
}
const failureFields=[['trigger','failWhen',180],['version','failVersion',64],['excluded','failExclude',180],['fix','failFix',240],['proof','failProof',200],['avoid','failAvoid',180]]
const failureKinds={tool:'failTool',turn:'failTurn',memory:'failMemory',pitfall:'failPitfall'}
const failureStatuses={open:'failOpen',recurred:'failRecurred',verified:'failVerified'}
const failureTime=at=>new Date(at).toLocaleString(undefined,{dateStyle:'short',timeStyle:'short'})
const failureButton=(action,key,cls='outline',attrs='')=>btn('failure:'+action,esc(mcText(key)),cls,'',attrs)
function failureList(d){
  const t=mcText,{stats,matched,items,offset}=d.result
  const metrics=[['failTotal',stats.total],['failUnique',stats.unique],['failRepeat',stats.repeated],['failResolved',stats.verified]]
  const filters=[['all','failAll'],['open','failOpen'],['repeat','failAgain'],['verified','failVerified']]
  const summary=`<div class="dataNums">${metrics.map(([k,n])=>`<div><span class="n">${n}</span><small>${esc(t(k))}</small></div>`).join('')}</div>`+
    `<small>${Object.entries(failureKinds).map(([k,label])=>esc(t(label))+' '+stats.byKind[k]).join(' · ')}<br>${esc(t('failCancel'))} ${stats.cancelled}</small>`+
    `<p class="mb-line small">${esc(t('failScope'))}</p>`
  const search=`<div class="field">${icon('search')}<input type="search" maxlength="80" autocomplete="off" aria-label="${esc(t('failFind'))}" placeholder="${esc(t('failFind'))}" value="${esc(d.query)}">${failureButton('search','failSearch','solid')}</div>`+
    `<div class="cluster">${filters.map(([k,label])=>chip('failure:'+k,esc(t(label)),d.filter===k)).join('')}</div>`
  const entries=items.map((g,i)=>btn('failure:item'+i,
    `<span class="grow mb-value"><b>${esc(g.name)}${g.kind==='pitfall'?'':' · '+esc(g.code)}</b><small>${esc(t(failureKinds[g.kind]))} · ${esc(t(g.status==='open'&&g.review?'failDraft':failureStatuses[g.status]))} · ${esc(failureTime(g.lastAt))}</small></span><b class="n">×${g.count}</b>${icon('right')}`,'entry')).join('')
  const pager=matched>12||offset?`<div class="split mb-line">${ib('failure:prev','left',t('failPrev'),offset?'':'disabled')}<span class="n">${Math.min(offset+1,matched)}–${offset+items.length} / ${matched}</span>${ib('failure:next','right',t('failNext'),offset+items.length<matched?'':'disabled')}</div>`:''
  const empty=stats.total?blank(t('failNotFound'),'',failureButton('reset','failReset')):blank(t('failNone'),t('failEmpty'),'')
  return `<div class="cluster">${desktop?failureButton('add','failAdd','solid'):''}${failureButton('reload','failReload')}</div>`+summary+
    (stats.total?search+spacer:'')+(entries||empty)+pager
}
function failureDetail(d,g){
  const t=mcText, review=g.review||{}, row=(key,value)=>`<div class="mb-line"><small>${esc(t(key))}</small><b>${esc(value)}</b></div>`
  const top=`<small>${esc(t(failureKinds[g.kind]))} · ${esc(t(failureStatuses[g.status]))} · ×${g.count}</small>`+
    `<h3 class="mb-line">${esc(g.name)}${g.kind==='pitfall'?'':' · '+esc(g.code)}</h3>`
  if(d.confirm)return top+`<p class="mb-line">${esc(t('failDeleteHelp'))}</p><div class="cluster">${failureButton('cancel','failReturn')}${failureButton('withdraw','failConfirm','solid')}</div>`
  const note=g.status==='recurred'?t('failOldFix'):g.status==='verified'?'':g.review?t('failDraft'):t('failPending')
  const actions=desktop?`<div class="cluster">${failureButton('edit','failEdit','solid')}${failureButton('confirm','failWithdraw')}</div>`:''
  const history=g.sources.map((src,i)=>{
    const when=failureTime(src.at)+(src.turn==null?'':` · ${t('failRound')} ${src.turn} / ${t('failEvent')} ${src.seq}`)
    return src.ref&&bySource.has(src.ref)?btn('failure:ref'+i,`<span class="grow">${esc(when)}</span>${icon('right')}`,'entry',t('failView')+' · '+when):`<p class="mb-line small">${esc(when)}</p>`
  }).join('')
  return top+actions+(note?`<p class="mb-line blue">${esc(note)}</p>`:'')+
    (g.laterSuccess?`<p class="mb-line small">${esc(t('failSuccess'))}</p>`:'')+
    failureFields.map(([k,label])=>review[k]?row(label,review[k]):'').join('')+hr+
    row('failFirst',failureTime(g.firstAt))+row('failLast',failureTime(g.lastAt))+row('failGroup',g.id.slice(0,10))+
    hr+`<b>${esc(t('failSource'))}</b>`+history
}
function failureForm(d){
  const fields=d.add?[['title','failName',80]]:failureFields
  const inputs=fields.map(([name,key,n])=>`<label>${esc(mcText(key))}<textarea data-review="${name}" rows="${name==='version'?1:2}" maxlength="${n}">${esc(d.draft[name]||'')}</textarea></label>`).join('')
  const save=d.add?failureButton('record','failNew','solid'):failureButton('review',d.verified?'failReopen':'failSave')+failureButton('verify','failVerify','solid')
  return `<p class="mb-line">${esc(d.add?mcText('failHow'):d.name)}</p><small>${esc(mcText(d.recurred?'failNewProof':'failHint'))}</small>`+inputs+`<div class="cluster">${save}</div>`
}
function failureBody(d){
  const t=mcText
  if(!d.busy&&!d.error&&!d.result&&!d.draft&&!d.invalidated){void failureFetch(d);return}
  const warning=d.error?`<p class="mb-error" role="alert">${esc(t(d.error))}</p>`:''
  let html
  if(d.busy)html=`<div role="status"><p>${esc(t(d.saving?'failSaving':'failLoad'))}</p><progress aria-label="${esc(t(d.saving?'failSaving':'failLoad'))}"></progress></div>`
  else if(d.invalidated)html=warning+failureButton('retry','failRetry')
  else if(d.draft)html=warning+failureForm(d)+(d.error?failureButton('reload','failDiscard'):'')
  else if(!d.result)html=warning+failureButton('reload','failReload')
  else if(!d.id)html=warning+failureList(d)
  else if(!d.result.items.length)html=blank(t('failGone'),'',failureButton('return','failReturn'))
  else html=warning+failureDetail(d,d.result.items[0])
  body.innerHTML=`<div class="scroll grow mb-review">${html}</div>`
  body.setAttribute('aria-busy',String(!!d.busy))
  for(const button of $$('.shHead button',sheet))button.disabled=savingReview(d)
  if(d.busy)sheet.focus({preventScroll:true})
  const field=$('input[type=search]',body)
  if(field)field.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();failureAction(d,'search')}}
  for(const input of $$('textarea[data-review]',body))input.oninput=()=>{d.draft[input.dataset.review]=input.value}
}
// This also covers a source opened from the sheet. Retain only the fact that
// the entry point was the console, never a parent with stale rows or drafts.
function expireReview(){
  if(signal.aborted)return false
  const chain=[...s.stack,s.panel],d=chain.find(item=>item?.type==='failures')
  if(!d)return false
  const fromConsole=chain.some(item=>item?.type==='console'),writing=savingReview(s.panel)
  for(const item of chain)failureInvalidated(item)
  d.title=mcText('failTitle');d.error=writing?'failUnconfirmed':'failInvalidated'
  s.panel=d;s.stack.length=0;s.returnFocus=null
  layer.classList.remove('orbit-focus','compact','detail')
  paintPanel()
  const {view,mode,name,generation}=snapshot
  holdReview({view,mode,name,generation},fromConsole)
  return true
}
// Only a still-visible sheet may consume its own response.
async function failureFetch(d,write,ref){
  if(d.busy||d.invalidated||signal.aborted||s.panel!==d)return
  d.busy=true;d.saving=!!write;d.error='';failureBody(d)
  if(write){
    updateFailureCount(null)
    for(const parent of s.stack)if(parent.type==='failures'){
      parent.result=null;parent.error='';parent.confirm=false
    }
  }
  const controller=new AbortController(),stop=()=>controller.abort()
  const pending=()=>!signal.aborted&&s.panel===d
  const timer=setTimeout(stop,15000)
  signal.addEventListener('abort',stop,{once:true})
  try{
    const params=new URLSearchParams({view:snapshot.view})
    if(!write){
      if(d.id)params.set('id',d.id)
      else for(const key of ['query','filter','offset'])params.set(key,d[key])
    }
    const options={signal:controller.signal,cache:'no-store',credentials:'same-origin',headers:{'x-memory-generation':snapshot.generation}}
    if(write)Object.assign(options,{method:'POST',headers:{...options.headers,'content-type':'application/json'},body:JSON.stringify(write)})
    const res=await fetch(API+'/failures?'+params,options),result=await res.json().catch(()=>null)
    if(!pending())return
    const verdict=failureResponse(res,result,snapshot)
    if(verdict==='invalidated')return expireReview()
    if(controller.signal.aborted)throw Error('timeout')
    if(verdict!=='ok')throw Error(result?.code||'request')
    if(write){
      if(write.action!=='withdraw'&&!validGeneration(result.id))throw Error('request')
      d.busy=false
      // Refresh all affected ancestors instead of reusing a pre-save list.
      while(s.stack.at(-1)?.type==='failures' && s.stack.at(-1).id)s.stack.pop()
      const list=s.stack.at(-1)
      if(list?.type==='failures'){list.result=null;list.scroll=0;list.error='';list.offset=0}
      if(write.action==='withdraw')back()
      else openPanel({type:'failures',title:mcText('failDetails'),id:result.id},true)
      toast(mcText(write.action==='withdraw'?'failRemoved':'failSaved'));return
    }
    if(!failurePage(result)||(d.id&&result.items.some(g=>g.id!==d.id)))throw Error('request')
    if(!d.id&&d.offset>0&&d.offset>=result.matched){
      d.offset=pageOfIssues(d.offset,result.matched);d.busy=false;return void failureFetch(d)
    }
    d.result=result;d.busy=false;d.invalidated=false;updateFailureCount(result.stats.total)
    if(ref){
      const g=result.items[0],r=bySource.get(ref)
      if(!r||!g?.sources.some(src=>src.ref===ref))throw Error('gone')
      // Revalidate the projection as well as the ledger. Never open previously
      // loaded full text for an edited, expired, or downgraded source.
      d.busy=true
      const check=await fetch(API+'/atlas?view='+snapshot.view,options),live=await check.json().catch(()=>null)
      if(!pending())return
      if(!check.ok||!matchesView(snapshot,live)||!failureFreshSnapshot(snapshot,live))return expireReview()
      if(controller.signal.aborted)throw Error('timeout')
      const oldRow=Array.isArray(snapshot.rows)?snapshot.rows.find(x=>x.id===ref):null,row=live.rows?.find(x=>x.id===ref)
      if(!oldRow||!row||atlasCanonical(oldRow)!==atlasCanonical(row))throw Error('gone')
      if(row.level!==r.level||row.text!==r.body||row.kind!==r.kind)throw Error('gone')
      d.busy=false;d.result=null;detail(r.id,[r]);return
    }
    paintPanel(!!d.restoreIssue,false)
  }catch(e){
    if(!pending())return
    d.busy=false;d.result=null;d.confirm=false
    d.error=({conflict:'failConflict',invalid:'failInvalid',gone:'failGone','evidence-required':'failNeed'})[e.message]||(write?'failWrite':'failRead')
    updateFailureCount(null)
    paintPanel()
  }finally{clearTimeout(timer);signal.removeEventListener('abort',stop)}
}
function failureAction(d,key){
  if(d.busy||d.invalidated||signal.aborted||s.panel!==d)return
  const group=d.result?.items?.[0]
  if(key==='return'){
    const parent=s.stack.at(-1);if(parent?.type==='failures'){parent.result=null;parent.error=''}
    return back()
  }
  if(key==='reload'&&d.draft){
    const parent=s.stack.at(-1);if(parent?.type==='failures'){parent.result=null;parent.error='';parent.confirm=false}
    return back()
  }
  if(key.startsWith('item')){
    const g=d.result?.items[Number(key.slice(4))]
    if(g){d.restoreIssue=g.id;openPanel({type:'failures',title:mcText('failDetails'),id:g.id})}
    return
  }
  if(key.startsWith('ref')){
    const ref=group?.sources[Number(key.slice(3))]?.ref
    if(ref)void failureFetch(d,null,ref)
    return
  }
  if(key==='add'&&desktop)return openPanel({type:'failures',title:mcText('failAdd'),add:true,draft:{},requestId:crypto.randomUUID()})
  if(key==='edit'&&group&&desktop)return openPanel({type:'failures',title:mcText('failEdit'),draft:reviewDraft(group),recurred:group.status==='recurred',name:group.name,id:group.id,revision:group.revision,verified:group.status==='verified'})
  if(key==='confirm'||key==='cancel'){d.confirm=key==='confirm';d.scroll=0;paintPanel(true);return}
  if(key==='withdraw'&&d.confirm&&group&&desktop)return void failureFetch(d,{action:key,id:group.id,revision:group.revision})
  if(d.draft&&desktop){
    if(key==='record'&&d.add)return void failureFetch(d,{action:key,requestId:d.requestId,title:d.draft.title})
    if(['review','verify'].includes(key)&&!d.add)return void failureFetch(d,{action:key,id:d.id,revision:d.revision,...d.draft})
    return
  }
  if(['open','all','repeat','verified','search','reset'].includes(key)){
    d.query=key==='reset'?'':($('input[type=search]',body)?.value||'').trim()
    if(key!=='search')d.filter=key==='reset'?'all':key
    d.offset=0
  }else if(key==='prev'||key==='next')d.offset=Math.max(0,d.offset+(key==='prev'?-12:12))
  else if(key==='reload')d.offset=0
  else return
  d.scroll=0;void failureFetch(d)
}
function summaryPanel(n,home){
  const label=desktop?(dual?'双人格双端 · 桌面':'桌面独立模式'):'双人格双端 · QQ 只读'
  const buttons=[btn('failures',icon('failures')+mcText('failTitle'),'outline'),btn('refreshSnapshot',mcText('atlasRefresh'),'outline')]
  if(desktop)buttons.push(btn('manager:manage',mcText('atlasTools'),'outline'),btn('manager:budget',mcText('atlasBudget'),'outline'),btn('manager:old',mcText('atlasArchive'),'outline'),btn('manager:note','写随手笔记','outline'),btn('manager:promise','管理约定','outline'))
  const metrics=[[n,'当前可见'],[shown.filter(r=>!r.age).length,'当天新增'],[shown.filter(r=>r.pinned).length,'常驻记录'],[liveRounds.length,'最近检索轮次']]
  return `<p class="desc">${esc(snapshot.name)} · ${label}</p><p class="small">${esc(mcText('atlasTitle'))} 0.1.9 R3 · ${esc(BUILD)}</p><div class="dataNums">${metrics.map(([v,k])=>`<div><span class="n">${v}</span><small>${k}</small></div>`).join('')}</div><p class="desc small">${dual?'点左上角「记忆测绘」切换人格。':''}只显示当前身份的可见记录。手动搜索和时间推演不计入真实召回，不给记录续期。</p>${spacer}<div class="cluster">${buttons.join('')}</div>${hr}${zones.map(([label,,key],i)=>btn('zone:'+i,`${icon(key)}<span class="grow">${label}</span><span class="n">${i?home[i]:snapshot.archiveCount}</span>${icon('right')}`,'entry')).join('')}`
}
































function runQuery(query,onAtlas=false){
 const rows=visible(),matches=lookup(query,rows);
 if(!matches.length){toast('当前范围没有匹配的记录');return}
 const round={query:query.trim(),matches,keep:Math.min(8,matches.length),filter:{kind:s.kind,zone:s.zone,days:s.days},total:rows.length};
 s.history.unshift(round);s.history=s.history.slice(0,16);
 if(onAtlas)showAtlasRound(round);else showRound(round);
}
function showRound(round){
 atlasRecall.start(round);
 closePanel(false);hideMenu();Object.assign(s,round.filter);s.auto=false;s.horizon=0;s.cams[2]=cam();s.selected=0;
 s.trace={...round,ranks:new Map(round.matches.map((m,i)=>[m.r.id,i])),only:false,speed:1,step:s.speed?1:round.matches.length,running:!!s.speed};
 s.page=2;render(true);stepAt=performance.now();
}






function stepMs(){return 600/((s.trace?.speed||1)*(s.speed||1))}
function traceSide(){
 const a=s.trace;
 $('.side').innerHTML=`<div class="sheet-head split"><div><div class="en muted">${a.byId?'RECALL / SESSION':'LOCAL SEARCH'}</div><h2 class="section-title">检索轨迹</h2></div>${ib('endTrace','close','关闭轨迹')}</div>
 <div class="traceTop"><div class="split"><b class="ellipsis" title="${esc(a.query)}">「${esc(a.query)}」</b>${btn('search','新检索'+icon('arrow'),'mini')}</div>
 <p class="small">${a.byId?'会话实际命中 '+a.keep+' 条':'本页匹配 '+a.matches.length+' 条　点亮 '+a.keep+' 条'}</p>
 <div class="row">${ib('step:-1','left','上一步')}${btn('toggleTrace','暂停','solid')}${ib('step:1','right','下一步')}${ib('again','replay','从头回放')}<select aria-label="回放速度">${[.5,1,2,4].map(v=>`<option ${v===a.speed?'selected':''} value="${v}">${v}×</option>`).join('')}</select><span id="progressText" class="n"></span></div><progress max="${a.matches.length}" value="0"></progress></div>
 <div class="scroll traceList">${a.matches.map(({r,reason},i)=>btn('hit:'+i,`<span class="idx">${pad(i+1)}</span><div class="grow"><span class="ttl ellipsis">${esc(r.title)}</span><small>${esc(reason)} · ${bands[bandOf(r,0)]}</small></div><small>${i<a.keep?'命中':'候选'}</small>`,'entry')).join('')}</div>
 <div class="split traceBottom">${btn('only','仅看命中','')}${btn('history','历史轮次 · '+s.history.length)}${a.byId?'':btn('explain','排序依据'+icon('right'))}</div>`;
 $('.traceTop select').onchange=e=>{a.speed=Number(e.target.value);stepAt=performance.now()};traceUI();
}
function traceUI(){
 const a=s.trace;if(!a||!$('.traceTop'))return;
 orbitCaption();const n=a.matches.length;$('#progressText').textContent=`${a.step}/${n}`;$('.traceTop progress').value=a.step;
 const toggle=$('[data-a=toggleTrace]');toggle.innerHTML=a.running?'暂停':a.step===n?'回放':'继续';
 $('[data-a="step:-1"]').disabled=a.step<=0;$('[data-a="step:1"]').disabled=a.step>=n;
 const only=$('[data-a=only]');only.classList.toggle('sel',a.only);only.textContent=a.only?'显示全部':'仅看命中';
 const list=$('.traceList');$('.current',list)?.classList.remove('current');const row=list.children[a.step-1];
 if(row){row.classList.add('current');const pos=rectFor(row).top-rectFor(list).top;
 if(pos<0||pos+row.offsetHeight>list.clientHeight)list.scrollTop+=pos-list.clientHeight*.28}
 invalidate();
}
function traceStep(i,run=false){const a=s.trace;if(!a)return;s.selected=orbitDetail()?s.panel.id:0;a.step=clamp(i,0,a.matches.length);a.running=run&&a.step<a.matches.length;stepAt=performance.now();traceUI()}
function replay(){if(s.trace)traceStep(s.speed?1:s.trace.matches.length,!!s.speed)}
// Timeline and mood share the same records and date index as the two maps.
function entry(r,mark=r.code,kind=false,a='entry:'+r.id){
 return btn(a,`<span class="idx">${esc(mark)}</span>${kind?`<span class="kind">${kinds[r.type]}</span>`:''}<div class="grow"><span class="ttl">${esc(r.title)}</span><small>${r.date} ${r.time}　${zones[r.zone][0]} · ${kinds[r.type]}</small></div>${icon('right')}`,'entry'+(r.id===s.selected?' current':''));
}
function histogram(data,chosen,action){
 const max=Math.max(...data.map(q=>q.value),1),showEvery=Math.max(1,Math.ceil(data.length/(mobile()?7:17)));
 return `<div class="hist">${data.map(({key,value,label,title},i)=>btn(`${action}:${key}`,`<span class="n">${value??''}</span><i style="height:${value?75*value/max:0}%"></i><small>${i%showEvery===0||i===data.length-1?label:''}</small>`,chosen===key?'sel':'',`${title} · ${value??'暂无采样'}`,value!=null?'':'disabled')).join('')}</div>`;
}
let timeGroups=[],timePage=0,timeSlice=[];
function groupTime(){
 const map=new Map();for(const r of shown){
  const mondayOffset=(new Date(anchor).getUTCDay()+6)%7;
  const k=s.unit===0?r.age:s.unit===1?Math.floor((r.age+6-mondayOffset)/7)*7:r.date.slice(0,7);
  if(!map.has(k))map.set(k,[]);map.get(k).push(r);
 }
 return [...map.values()].map(rows=>{const first=rows[0],last=rows.at(-1);const label=s.unit===2?first.date.slice(0,7):s.unit===1?`${md(last.age)} – ${md(first.age)}`:first.date;
 return {key:first.age,title:label,value:rows.length,label:s.unit===2?first.date.slice(5,7)+' 月':md(first.age),rows}});
}
function timeline(){
 timeGroups=groupTime();if(!timeGroups.length){view.innerHTML=`<div class="content">${blank('这一段没有记录','当前日期和分区内没有匹配的记录。',btn('clear','清除筛选','solid'))}</div>`;return}
 let index=timeGroups.findIndex(g=>g.rows.some(r=>r.age===s.date));if(index<0)index=0;
 const group=timeGroups[index];s.date=group.key;timeSlice=group.rows;
 timePage=mobile()?10:24;
 const offset=Math.floor(index/timePage)*timePage,windowed=timeGroups.slice(offset,offset+timePage).reverse();
 view.innerHTML=`<div class="content" id="timeline">${histogram(windowed,group.key,'date')}<div class="chron"><div class="dates stack scroll">${timeGroups.map(g=>btn('date:'+g.key,`<span class="n">${g.title}</span><small>${g.value} 条</small>`,g===group?'sel':'')).join('')}</div>
 <div class="entries stack"><div class="split sheet-head"><div class="section-title n">${group.title}</div><div class="row">${['日','周','月'].map((n,i)=>btn('unit:'+i,'按'+n,s.unit===i?'sel':'')).join('')}</div></div><div class="scroll grow">${group.rows.map(r=>entry(r,s.unit?md(r.age):r.time,true)).join('')}</div></div></div></div>`;
 const list=$('.dates'),current=$('.sel',list);list.scrollTop=current.offsetTop-list.offsetTop-list.clientHeight*.33;list.scrollLeft=current.offsetLeft-list.offsetLeft-list.clientWidth*.3;
 const selected=$('.entries .current');if(selected){const parent=selected.parentElement;parent.scrollTop+=rectFor(selected).top-rectFor(parent).top-parent.clientHeight*.28}
 $('[data-a=older]').disabled=index===timeGroups.length-1;$('[data-a=newer]').disabled=!index;
}
function moveDate(d){if(!timeGroups.length)return;const i=timeGroups.findIndex(g=>g.key===s.date);s.date=timeGroups[clamp(i+d,0,timeGroups.length-1)].key;s.selected=0;render()}
function observedAges(){return [...moodDays.keys()].filter(a=>a>=0&&(!s.days||a<s.days)).sort((a,b)=>a-b)}
function mood(){
  const ages=observedAges();
  if(!ages.length){view.innerHTML='<div class="content">'+blank('暂无情绪采样',desktop?'当前人格在此范围内还没有完整的九维记录。':mcText('driveMissing'),filtered()?btn('clear','清除筛选','solid'):btn('refreshSnapshot',mcText('atlasRefresh'),'outline'))+'</div>';return}
  if(!ages.includes(s.moodAge))s.moodAge=ages[0];
  const j=ages.indexOf(s.moodAge),prev=ages[j+1],today=shown.filter(r=>r.age===s.moodAge);
  const mean=age=>moodDays.get(age)?.map(v=>round(v))||[];
  const values=mean(s.moodAge),prior=mean(prev),start=Math.floor(s.moodAge/s.period)*s.period;
  const data=Array.from({length:s.period},(_,i)=>{const age=start+s.period-i-1;return {key:age,title:ymd(age),label:md(age),value:ages.includes(age)?mean(age)[s.axis]:null}});






 const vertex=(i,r)=>[300+r*sin(i*TAU/9),275-r*cos(i*TAU/9)];
 const poly=vals=>dims.map((_,i)=>vertex(i,1.86*vals[i]).map(x=>x.toFixed(2)).join(',')).join(' ');
 const angle=vertex(s.axis,186);
 const regions=moodTargets(values,(i,r)=>vertex(i,186*r),true);
 const hot=i=>regions[i].map(pt=>pt.map(x=>x.toFixed(2)).join(',')).join(' ');
 const svg=`<svg viewBox="0 0 600 545" aria-label="九维情绪雷达，选择维度可查看趋势">
 ${[20,40,60,80,100].map(v=>`<polygon fill="none" stroke="${v===100?'#777c74':'#c1c4bd'}" points="${poly(dims.map(()=>v))}"/>`).join('')}
 ${dims.map((_,i)=>`<path d="M300 275 L${vertex(i,186).join(' ')}" stroke="#afb3ab" stroke-dasharray="3 4"/>`).join('')}
 <path d="M300 275 L${angle.join(' ')}" stroke="var(--accent)" stroke-width="1.5"/>
 ${prev==null?'':`<polygon fill="none" points="${poly(prior)}" stroke="#73776f" stroke-width="1.75" stroke-dasharray="5 5"/>`}
 <polygon fill="var(--accent)" fill-opacity=".065" stroke="var(--accent)" stroke-width="2" points="${poly(values)}"/>
 ${dims.map((n,i)=>{const [x,y]=vertex(i,236);return `<g class="axis ${s.axis===i?'sel':''}" data-a="axis:${i}" tabindex="0" role="button" aria-pressed="${s.axis===i}" aria-label="${n} ${values[i]}"><polygon points="${hot(i)}" fill="transparent" pointer-events="all"/><polygon points="${hot(i+dims.length)}" fill="transparent" pointer-events="all"/><text x="${x}" y="${y-5}" text-anchor="middle" font-size="${mobile()?22:18}" font-weight="700">${n}</text><text class="n" x="${x}" y="${y+20}" text-anchor="middle" font-size="21">${values[i]}</text></g>`}).join('')}
 </svg>`;
 const delta=values[s.axis]-prior[s.axis];
 view.innerHTML=`<div class="radar">${svg}</div><section class="side moodSide"><div class="sheet-head split"><div class="row">${ib('moveday:1','left','上一个有记录的日期',prev==null?'disabled':'')}<span class="section-title n">${ymd(s.moodAge)}</span>${ib('moveday:-1','right','下一个有记录的日期',j===0?'disabled':'')}</div><small>${esc(mcText(desktop?'driveMean':'driveChatMean'))}</small></div>
 <div class="split"><div class="row"><span class="score blue">${values[s.axis]}</span><b class="section-title">${dims[s.axis]}</b></div><small>${prev==null?'无前次观测':`虚线 ${md(prev)}　${delta>0?'+':''}${delta}`}</small></div>
 <p class="mb-explain" aria-live="polite">${esc(mcText('drive'+s.axis))} ${desktop?esc(mcText('driver'+s.axis)):''}<small>${esc(mcText('driveIntro'))} ${desktop?'':esc(mcText('driveSource'))}</small></p>
 ${histogram(data,s.moodAge,'mday')}<div class="split"><b>当日片段 · ${today.length}</b>${btn('showDay','查看当日'+icon('right'),'mini','',today.length?'':'disabled')}</div>
 <div class="scroll grow">${today.map(r=>entry(r,r.time)).join('')}</div></section>`;
}
// One inspector stack. Changing a record never discards the originating list,
// its scroll position, or the frozen point on the drawing underneath.
function hideMenu(){menu.hidden=true;s.menu='';menu.innerHTML=''}
function openPanel(data,replace=false){
 const entering=!s.panel||!!data.preview;
 hideMenu();clearHover();activeZone=-1;
 if(!s.panel)s.returnFocus=shadow.activeElement;
 else if(!replace){s.panel.scroll=$('.scroll',body)?.scrollTop||0;s.stack.push(s.panel);if(s.stack.length>20)s.stack.shift()}
 if(s.trace?.running&&!orbitDetail(data)){s.trace.running=false;traceUI()}
 if(s.auto){s.auto=false;if(s.page===2)scaleUI()}
 s.panel=data;app.inert=true;layer.hidden=false;syncGraph();paintPanel(true,entering);
}
function closePanel(restore=true){
 if(!s.panel||savingReview(s.panel))return;
 const top=restore?s.panel.returnLook:null;
 releaseStar();layer.classList.remove('orbit-focus','compact');
 panelEntrance.stop();s.panel=null;s.stack.length=0;layer.hidden=true;app.inert=false;body.innerHTML='';$('#connector').innerHTML='';
 if(restore&&s.returnFocus?.isConnected)s.returnFocus.focus({preventScroll:true});s.returnFocus=null;invalidate();floatLabel();orbitPick();
 if(top!=null)restoreLook(top);
}
function dismissSheet(){if(s.panel?.preview&&s.stack.length)back();else closePanel()}
function back(){
 if(savingReview(s.panel))return
 if(!s.stack.length)return closePanel()
 s.panel=s.stack.pop();if(s.panel.type==='detail')s.selected=s.panel.id
 if(s.panel.type==='failures'&&!s.panel.draft){s.panel.result=null;s.panel.error='';s.panel.confirm=false}
 paintPanel(true,false)
}
function sourcePoint(){
 if(s.panel?.type==='failures' && s.page===0){
   const pin=$('.mb-review-node .i');if(pin){const box=rectFor(pin);return {x:box.left+box.width/2,y:box.top+box.height/2}}
 }
 if(!plane)return null;const box=rectFor(plane.el),d=s.panel;
 let q=d.type==='detail'?plane.points.find(p=>p.r.id===d.id):d.zone!=null?plane.hubs[d.zone]:null;
 if(q&&!q.hidden&&!q.veiled&&q.x>=0&&q.x<=plane.w&&q.y>=0&&q.y<=plane.h)return {x:box.left+q.x,y:box.top+q.y};return null;
}
function dock(){
 const q=sourcePoint(),orbitFocus=!!q&&orbitDetail(),left=q&&!orbitFocus&&q.x>innerWidth*.5;
 layer.classList.toggle('orbit-focus',orbitFocus);layer.classList.toggle('compact',orbitFocus&&mobile());
  if(orbitFocus)placeInspector();
 sheet.classList.toggle('left',!!left);layer.classList.toggle('detail',!!q);
 const el=$('#connector');el.innerHTML='';el.style.removeProperty('--accent');if(!q||mobile())return;
 if(plane?.orbit)el.style.setProperty('--accent',plane.points.find(pt=>pt.r.id===s.panel.id)?.color||plane.ink);
 const box=rectFor(sheet),toX=left?box.right:box.left,toY=clamp(q.y,box.top+70,box.bottom-72),dx=left?-1:1;
 if(dx*(toX-q.x)<32)return;
 const midX=q.x+dx*Math.min(46,abs(toX-q.x)*.22),midY=toY+(q.y>innerHeight/2?-36:36);
 el.innerHTML=`<path pathLength="1" d="M${q.x} ${q.y} L${midX} ${midY} H${toX}"/><circle cx="${q.x}" cy="${q.y}" r="7" stroke="var(--accent)" fill="none"/><rect x="${toX-2}" y="${midY-2}" width="4" height="4" fill="var(--accent)"/>`;
}
function listPanel(title,rows,extra={}){openPanel({type:'list',title,rows,query:'',...extra})}
function zonePanel(i){
 if(i===0){if(desktop)go('desktop','old');else toast('QQ 旧档仅计数，不混入当前聊天。');return}
  s.focus=i;const filteredRows=shown.filter(r=>r.zone===i);
 if(s.page===0){for(const [j,item] of plane.hubs.entries()){item.el.classList.toggle('focus',j===i);item.label.classList.toggle('focus',j===i)}positionAtlas();paint()}
 listPanel(zones[i][0],filteredRows,{zone:i});
}
function bandPanel(i){listPanel(bands[i],plane.groups[i],{band:i})}
function detail(id,rows=shown,replace=false){
 const r=rec(id);if(!r)return;
 s.selected=r.id;const source=rows.includes(r)?rows:[r];
 if(plane&&(!plane.orbit||!plane.points.some(q=>q.r===r&&!q.veiled&&q.x>=0&&q.y>=0&&q.x<=plane.w&&q.y<=plane.h))){ensurePoint(r);paint()}
 openPanel({type:'detail',title:'记忆详情',id:r.id,rows:source},replace);
}
function searchPanel(query=''){openPanel({type:'search',title:'检索记忆',query,rows:shown.slice()})}
const specs=pairs=>`<div class="specs">${pairs.map(([k,v])=>`<div><span class="muted">${k}</span><b>${v}</b></div>`).join('')}</div>`;
function paintPanel(enter=false,animate=false){
 panelEntrance.stop();
 const d=s.panel;if(!d)return;
 const priorAction=shadow.activeElement?.dataset?.a,priorSetting=shadow.activeElement?.dataset?.setting;
 const priorScroll=!enter?$('.scroll',body)?.scrollTop:0;
 const eng={detail:'MEMORY RECORD',search:'LOCAL SEARCH',list:'ARCHIVE INDEX',console:'CONTROL DESK',history:'SEARCH HISTORY',explain:'MATCHING NOTES',failures:'FAILURE REVIEW'};
 $('.shHead').innerHTML=`<div class="row">${s.stack.length?ib('back','back','返回上一层'):''}<div><div class="en">${eng[d.type]}　/　${desktop?'DESKTOP':'QQ'}</div><h2 id="panelTitle">${esc(d.title)}</h2></div></div>${ib('close','close','关闭')}`;
 body.innerHTML='';body.removeAttribute('aria-busy');
 if(d.type==='list'||d.type==='search')listBody(d);
 if(d.type==='detail')detailBody(d);
 if(d.type==='console')consoleBody(d);
 if(d.type==='failures')failureBody(d);
 if(d.type==='history')body.innerHTML=`<div class="scroll grow accentLine">${s.history.map((q,i)=>btn('round:'+i,`<div class="grow"><b class="ttl ellipsis">${esc(q.query)}</b><small>${q.byId?'会话召回':'本页搜索'} · ${q.keep} 条</small></div>${icon('replay')}`,'entry')).join('')||blank('暂无检索记录','按 / 输入关键词，播放一轮检索轨迹。',btn('search','检索记忆','solid'))}</div><div class="shFoot split"><small>最近会话与本页搜索。</small>${s.history.some(item=>!item.byId)?btn('clearHistory','清除本页搜索','outline'):''}</div>`;
 if(d.type==='explain')body.innerHTML=`<div class="scroll grow accentLine"><p class="desc">在当前筛选内逐条查找。空格分开的词必须全部出现，优先匹配编号、标题，再看标签、正文和归档信息。</p>${specs([['记录编号','18 分'],['标题','12 分'],['标签','8 分'],['正文','4 分'],['分区、日期、类型','2 分']])}${hr}<p class="desc">每个词只计最高一项。同分按时间倒序，最多取前八条点亮。图谱用亮蓝环标出召回，普通小点仍作参照。轨道上，常驻点和卫星按召回顺序亮起并连线，空心圈仅表示候选。完整顺序见右侧列表。</p><p class="desc muted">图谱按位置从左到右点亮召回记录；轨道按本页打分顺序回放。它展示匹配过程，不表示实际交付或被模型采用。</p></div>`;

 if(!d.invalidated){if(plane)paint();dock()}
 if(d.scroll&&$('.scroll',body))$('.scroll',body).scrollTop=d.scroll;
 const field=$('input[type=search]',body);if(enter){
   let target=field&&!mobile()?field:sheet
   if(d.type==='failures'&&d.restoreIssue&&d.result){
     const index=d.result.items.findIndex(item=>item.id===d.restoreIssue)
     target=$(`[data-a="failure:item${index}"]`,body)||target;delete d.restoreIssue
   }
   target.focus({preventScroll:true})
 }
 else {
  const scroller=$('.scroll',body);if(scroller&&priorScroll!=null)scroller.scrollTop=priorScroll;
  const replacement=$$('[data-a],[data-setting]',sheet).find(e=>!e.disabled&&((priorAction&&e.dataset.a===priorAction)||(priorSetting&&e.dataset.setting===priorSetting)));
  (replacement||sheet).focus({preventScroll:true});
 }
 if(animate&&d.type!=='failures')panelEntrance.play();else inkMotion.cancel();
}
function listBody(d){
 const search=d.type==='search',note=desktop&&(d.zone===6||d.zone===4);
 const extras=d.zone!=null?zones[d.zone][3]:d.band!=null?(s.horizon?`推演 +${s.horizon} 天　`:'当前　')+bandNote[d.band]:'';
 body.innerHTML=`${extras?`<p class="desc small">${extras}</p>${spacer}`:''}<div class="field">${icon('search')}<input type="search" maxlength="72" placeholder="${search?'输入标题、关键词或编号':'在列表中查找'}" aria-label="${search?'检索关键词':'列表关键词'}" autocomplete="off" value="${esc(d.query)}">${search?btn('run','检索','solid'):''}</div>
 ${search?`<div class="cluster">${examples.map((e,i)=>chip('sample:'+i,e,false)).join('')}</div>`:''}
 <div id="matchInfo" class="split searchSummary"></div><div class="scroll grow" id="rows"></div>
 ${search?`<div class="shFoot split">${btn('history',icon('clock')+'历史轮次')}${btn('otherRun',s.page===0?'轨道回放'+icon('trace'):'图谱点亮'+icon('graph'),'solid')}</div>`:note?`<div class="shFoot">${btn('note:'+d.zone,icon('plus')+(d.zone===4?'管理约定':'写一条笔记'),'solid')}</div>`:''}`;
 const input=$('input',body);input.oninput=()=>{d.query=input.value;d.scroll=0;refreshResults()};
 input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();if(search&&d.matches.length)runQuery(d.query,s.page===0);else if(d.displayed.length)detail(d.displayed[0].id,d.displayed)}};
 refreshResults();
}
function refreshResults(){
 const d=s.panel,search=d.type==='search',q=d.query.trim();
 d.matches=q?lookup(q,d.rows):[];d.displayed=q?d.matches.map(h=>h.r):d.rows;
 const list=d.displayed,desc=q?`${list.length} 条匹配`:`${search?'当前范围 · ':''}${list.length} 条记录`;
 $('#matchInfo').innerHTML=`<small>${desc}</small>`+(search?btn('explain','排序依据'+icon('right'),'mini'):d.zone!=null&&d.rows.length?btn('isolate','仅看此区'+icon('center'),'mini'):btn('reverse',d.reverse?'从新到旧':'从旧到新','mini'));
 const nodata=d.zone!=null&&records.every(r=>r.zone!==d.zone);
 if(d.reverse)d.displayed=list.slice().reverse();
 $('#rows').innerHTML=d.displayed.map(r=>entry(r,r.code)).join('')||blank(q?'没有匹配项':nodata?'这个分区还是空的':'暂无记录',q?'试试更短的词，或使用上方的示例。':nodata?'空分区仍保留入口，方便随时返回查看。':'当前条件没有命中记录。',q?btn('clearInput','清空关键词','outline'):filtered()?btn('clear','清除筛选','outline'):d.zone===0?btn('future','查看 +130 天推演','outline'):btn('close','返回','outline'));
 $('#rows').scrollTop=0;$$('[data-a=run],[data-a=otherRun]',body).forEach(el=>el.disabled=!q||!list.length);
}
function detailBody(d){
 const r=rec(d.id),idx=d.rows.indexOf(r),day=s.page===2?s.horizon:0;
 const peers=shown.filter(other=>other!==r&&(other.topic===r.topic||r.type===3&&r.project&&other.tags.includes(r.project))).slice(0,4);
 const round=s.page===0?atlasRecall.current:s.page===2?s.trace:null;
 const rank=round?.matches.findIndex(h=>h.r.id===r.id)??-1,match=rank<0?null:round.matches[rank];
 body.innerHTML=`<div class="scroll grow"><div class="split accentLine"><span class="n blue">${r.code}　/　${kinds[r.type]}</span><small>${r.date}　${r.time}</small></div>
 <h3 class="detailTitle">${esc(r.title)}</h3><p class="desc">${esc(r.body)}</p>${spacer}<div class="cluster tags">${r.tags.map(v=>`<span># ${esc(v)}</span>`).join('')}</div>
 ${specs([['所属分区',zones[r.zone][0]],[day?`推演 +${day} 天`:'当前保留',`${bands[bandOf(r,day)]} · ${level(r,day)} · ${Math.round(rate(r,day))}%`],...(match?[[round.byId?'会话检索':'本页搜索',`第 ${rank+1} 位 · ${rank<round.keep?'召回':'候选'}`],['匹配依据',round.byId?'会话实际命中':`${esc(match.reason)} · ${match.score} 分`]]:[])])}
 ${day?'<p class="keyline muted">正文显示当前可读内容，未来保留状态只作推演。</p>':''}${spacer}<div class="cluster">${recordLocator(snapshot,r,day)?btn('recordSource',icon('edit')+esc(mcText('recordLink')),'chip'):''}${['图谱定位','时间轴','轨道定位','当天情绪'].map((v,i)=>i===3&&!moodDays.has(r.age)?'':btn('locate:'+i,icon(tabs[i][3])+v,'chip')).join('')}</div>
 ${peers.length?`${hr}<b>相关记录</b>${spacer}${peers.map(other=>entry(other,other.code,false,'related:'+other.id)).join('')}`:''}</div>
 <div class="shFoot split">${ib('next:-1','left','上一条',d.rows.length<2?'disabled':'')}<span class="n">${idx+1}　/　${d.rows.length}</span>${ib('next:1','right','下一条',d.rows.length<2?'disabled':'')}</div>`;
}








// A sheet is the real, focusable DOM throughout its entrance. Only the opening
// gets an effect: changing tabs, filtering and paging within it do not replay it.
const entranceModes = [
 ['tiles','方块拼合','<path d="M3 4h4v4H3zM5 13h6v6H5zM14 14h7v7h-7z"/><path fill="currentColor" d="M12 3h8v8h-8z"/>'],
 ['ink','点线勾勒','<path d="M3 14v6h18V4H10v7H6"/><circle cx="4" cy="11" r="2" fill="currentColor"/>'],
 ['fade','淡入','<g fill="currentColor" stroke="none"><path opacity=".2" d="M2 4h5v16H2z"/><path opacity=".53" d="M9 4h5v16H9z"/><path d="M16 4h5v16h-5z"/></g>'],
 ['none','直接显示','<path d="M2.5 4.5h19v15h-19zM3 9h18"/><path stroke-width="2" d="M5 7h2"/>']
];
function lookOptions(){
 const row=(field,label,items)=>`<div class="group"><small>${label}</small><div class="cluster" role="group" aria-label="${label}">${items.map(([k,v])=>chip(field+':'+k,v,k===s[field])).join('')}</div></div>`;
 const effects=entranceModes.map(([key,label,shape])=>chip('entrance:'+key,`<svg viewBox="0 0 24 24" aria-hidden="true">${shape}</svg>${label}`,s.entrance===key)).join('');
 const flags=[['grain','纸面微粒'],['scatter','粒子扩散'],['labels','分区标注']].map(([k,v])=>`<label class="check"><input type="checkbox" data-setting="${k}" ${s[k]?'checked':''}>${v}</label>`).join('');
 return `<div class="look-set">
  ${row('theme','纸色',Object.entries(classicPapers).map(([key,p])=>[key,p.label]))}
  ${row('speed','图谱动效',[[1,'常速'],[.4,'慢放'],[0,'静态']])}
  <div class="group"><div class="split entrance-title"><small>会话框入场</small>${btn('tryEntrance',icon('play')+'预览','mini','预览会话框入场')}</div>
   <div class="entrances" role="group" aria-label="会话框入场">${effects}</div>
   <small class="reduce-note">系统已开启减少动态效果，会话框将直接显示。</small>
  </div><div class="toggles">${flags}</div></div>`;
}
function selectEntrance(value){
 if(!entranceModes.some(([key])=>key===value))return;
 s.entrance=value;
 // Preserve scroll, keyboard focus and the current scan even on a short screen.
 for(const el of $$('.entrances [data-a]')){
  const on=el.dataset.a==='entrance:'+value;
  el.classList.toggle('on',on);el.setAttribute('aria-pressed',String(on));
 }
}
function tryEntrance(){
 const returnLook=s.menu==='look'?menu.scrollTop:null;
 listPanel(filtered()?'筛选档案':'全部档案',shown.slice(),{preview:true,returnLook});
}
function restoreLook(top){
 showMenu('look',$('[data-a="look"]'),false);
 menu.scrollTop=top;
 $('[data-a="tryEntrance"]',menu).focus({preventScroll:true});
}
const panelEntrance=(()=>{
 const reduced=matchMedia('(prefers-reduced-motion: reduce)');
 let raf=null,fade=null;
 function stop(){
  if(raf!==null){cancelAnimationFrame(raf);raf=null}
  panelTiles.reset();
  if(fade){fade.cancel();fade=null}
  if(inkMotion.state()?.kind==='panel')inkMotion.cancel();
 }
 function play(){
  if(reduced.matches||document.hidden||!s.panel||layer.hidden){inkMotion.cancel();return}
  if(s.entrance==='ink'){inkMotion.panel();return}
  inkMotion.cancel();
  if(s.entrance==='none')return;
  if(s.entrance==='fade'){
   if(sheet.animate){
    const run=fade=sheet.animate([{opacity:0},{opacity:1}],{duration:240,easing:'ease-out'});
    run.onfinish=()=>{if(fade===run)fade=null};
   }
   return;
  }
  const start=performance.now();
  function step(now){
   raf=null;
   if(!s.panel||layer.hidden||document.hidden||reduced.matches||now-start>=640){stop();return}
   panelTiles.draw(Math.max(0,now-start));
   raf=requestAnimationFrame(step);
  }
  step(start);
 }
 // Finish the reveal immediately when the reader starts using its contents.
 for(const event of ['pointerdown','keydown','input','wheel','touchstart'])listen(sheet,event,stop,{capture:true,passive:true});
 listen(layer,'pointerdown',e=>{
  if(e.target!==layer||raf===null)return;
  const box=rectFor(sheet);
  if(localX(e)>=box.left&&localX(e)<=box.right&&localY(e)>=box.top&&localY(e)<=box.bottom)stop();
 },{passive:true});
 listen(window,'resize',stop,{passive:true});
 listen(document,'fullscreenchange',stop);
 listen(document,'visibilitychange',()=>{if(document.hidden)stop()});
 listen(reduced,'change',()=>{if(reduced.matches)stop()});
 return {play,stop};
})();
function consoleBody(d){
 const n=shown.length,home=zones.map((_,j)=>shown.filter(r=>r.zone===j).length);
 let inner='';
 if(!d.tab)inner=summaryPanel(n,home);
 if(d.tab===1)inner=`<h3>保留规则</h3>${specs([['常驻','人物和固定文档'],['0 – 29 天','原文'],['30 – 79 天','摘要'],['80 – 129 天','关键词'],['130 天起','旧档残影']])}${hr}<p class="desc">图谱上，蓝点代表近三天，墨点代表其他记忆。小点随画面大小和间距抽样，分区数字按完整记录统计。点击小点查看详情，或从「浏览档案」查看全部记录。半透明球内的星点代表常驻记忆，不随时间迁出。每颗卫星独立绕行，保留率越高，离球心越近。球外平时最多显示 10 颗，窄屏最多 8 颗。检索覆盖筛选范围内的全部记录，隐藏的记忆也会在命中时出现。命中的星点按召回顺序以细线相连，空心候选不参与连线。点星看详情时，只有这颗星停下并收起尾迹；关闭详情后从原处继续。点球内空白或分带可查完整记录。推演从读取记忆的时刻开始，常驻条目也会抽样显示。</p>${spacer}${btn('future','查看 +130 天推演'+icon('arrow'),'solid')}`;
 if(d.tab===2)inner=`<h3>经典 · 外观</h3>${lookOptions()}${hr}<p class="desc small">静态时图谱和轨道停止旋转，检索直接显示命中。会话框随纸色换色，入场方式可单独选择。点「预览」即可试用。</p>`;
 if(d.tab===3)inner=`<h3>操作索引</h3>${spacer}${[['/','检索记忆'],['1 – 4','切换主视图'],['Esc','返回上层或关闭菜单'],['← →','翻阅档案或切换时间'],['+ / −','缩放图谱与轨道'],['0','重置视角'],['空格','画布聚焦时：暂停 / 继续轨迹或推演']].map(([k,v])=>`<div class="split keyline"><kbd>${k}</kbd>${v}</div>`).join('')}${hr}<p class="desc">记忆轨道：拖动球体旋转，点球内常驻星或球外卫星查看详情，点球内空白浏览档案。图谱：点蓝点或墨点查看记忆，放大可见更多。按 / 搜索后回车，亮蓝环会沿双线逐个标出本轮命中。点底部「检索轨迹」回放会话或重播，按 Esc 清除高亮。点标签展开分区，点记录查看详情；也可以拖动画布，用滚轮或双指缩放。按 Tab 选中画布后，用方向键逐点浏览、回车打开。</p>${spacer}${btn('trace',icon('trace')+'体验检索轨迹','solid')}`;
 body.innerHTML=`<div class="cluster">${['总览','寿命','外观','操作'].map((n,i)=>chip('ctab:'+i,n,d.tab===i)).join('')}</div>${hr}<div class="scroll grow">${inner}</div>`;
}
function showMenu(name,trigger,animate=true){
 if(s.menu===name&&!menu.hidden){hideMenu();return}
 clearHover();s.menu=name;menu.hidden=false;
 if(name==='look')menu.innerHTML=`<div class="split"><b>经典 · 纸上双线</b>${ib('dismiss','close','关闭菜单')}</div>${lookOptions()}${hr}${btn('refreshSnapshot',mcText('atlasRefresh'),'mini')}${bar}${btn('help','操作说明'+icon('arrow'),'mini')}`;
 else menu.innerHTML=`<div class="split"><b>筛选记录</b>${ib('dismiss','close','关闭菜单')}</div><div class="group"><small>时间</small><div class="cluster">${[[0,'不限'],[3,'近三天'],[7,'7 天'],[30,'30 天']].map(([v,n])=>chip('range:'+v,n,v===s.days)).join('')}</div></div><div class="group"><small>主分区</small><div class="options">${['全部',...zones.map(z=>z[0])].map((z,i)=>i===1?'':chip('region:'+(i-1),z,i-1===s.zone)).join('')}</div></div>${hr}<div class="split">${btn('clear','清除筛选','mini')}${btn('dismiss',`查看 ${shown.length} 条`,'solid')}</div>`;
 const rect=rectFor(trigger);menu.style.top=clamp(rect.bottom+8,8,innerHeight-menu.offsetHeight-8)+'px';menu.style.left=clamp(rect.right-menu.offsetWidth,10,innerWidth-menu.offsetWidth-10)+'px';
 if(animate)inkMotion.menu(trigger);else inkMotion.cancel();
}
function refreshLook(){
 const source=s.menu,scope=s.panel?sheet:menu,scrollBox=s.panel?$('.scroll',body):menu;
 const active=shadow.activeElement,a=active?.dataset.a,key=active?.dataset.setting;
 const off=scrollBox?.scrollTop||0,y=view.scrollTop;
 appearance();render();view.scrollTop=y;
 if(s.panel)paintPanel();else if(source){hideMenu();showMenu(source,$('[data-a="'+source+'"]'),false)}
 const box=s.panel?$('.scroll',body):menu;if(box)box.scrollTop=off;
 if(a||key)$$('[data-a],[data-setting]',scope).find(el=>a?el.dataset.a===a:el.dataset.setting===key)?.focus({preventScroll:true});
}
function filterChanged(keep=false){closePanel(false);hideMenu();s.trace=null;s.auto=false;s.selected=0;s.cams[0]=cam();s.cams[2]=cam();s.focus=s.zone>=0?s.zone:s.kind===3?5:3;render();if(keep)showMenu('filter',$('[data-a=filter]'))}
function locate(pageId){
 const r=rec(s.panel.id);if(!r)return;s.selected=r.id;s.focus=r.zone;s.date=r.age;s.moodAge=r.age;
 if(pageId===1)s.unit=0;
 if(pageId===0||pageId===2){s.cams[pageId]=cam();if(pageId===2)s.trace=null}
 page(pageId);
 if(pageId===2&&plane.ids.has(r.id)&&!plane.points.some(q=>q.r===r&&!q.veiled)){runQuery(r.code);return}
 if(plane){if(pageId===0){plane.cam.k=1.65;paint();ensurePoint(r,true)}else ensurePoint(r);paint()}
}
function fullIcon(){const active=!!shadow.fullscreenElement||surface.classList.contains('immersive'),el=$('[data-a=full]');
 el.innerHTML=icon(active?'collapse':'expand');el.setAttribute('aria-label',el.title=active?'退出全屏':'全屏');
}
async function fullscreen(){
 if(shadow.fullscreenElement){await document.exitFullscreen();return}
 if(surface.classList.contains('immersive')){surface.classList.remove('immersive');fullIcon();reflow();return}
 try{await surface.requestFullscreen()}
 catch{surface.classList.add('immersive');fullIcon();reflow();toast('当前窗口限制全屏，已切换到紧凑视图。按 Esc 返回。')}
}
function changeRecord(dir){const d=s.panel;if(d?.type!=='detail')return;const k=d.rows.indexOf(rec(d.id));detail(d.rows[(k+dir+d.rows.length)%d.rows.length].id,d.rows,true)}
function action(key,el){
 const [a,v]=key.split(':'),i=Number(v),d=s.panel,tr=s.trace;
 if(!menu.hidden&&!menu.contains(el)&&a!=='look'&&a!=='filter')hideMenu();
 switch(a){
 case 'failures':openPanel({type:'failures',title:mcText('failTitle'),filter:'all',query:'',offset:0});break;
 case 'failure':if(d?.type==='failures')failureAction(d,v,el);break;
 case 'switchIdentity':if(dual)go(desktop?'qq':'desktop');break;
  case 'refreshSnapshot':go(snapshot.view,'',true);break;
  case 'manager':if(desktop)go('desktop',v);break;
  case 'recordSource':{
   const locator=desktop&&d?.type==='detail'&&d.id===s.selected&&recordLocator(snapshot,rec(d.id),s.page===2?s.horizon:0);
   if(locator)go('desktop','manage',false,locator);else toast(mcText('recordChanged'));
   break;
  }
  case 'home':releaseStar();orbitTiming.clear();atlasRecall.clear();s.orbitShift=0;t=0;clearFilter();s.cams[0]=cam();s.selected=0;s.focus=3;s.horizon=0;s.trace=null;page(0);break;
 case 'page':page(i);break;
 case 'full':fullscreen();break;
 case 'look':case 'filter':showMenu(a,el);break;
 case 'close':dismissSheet();break;
 case 'dismiss':hideMenu();break;
 case 'back':back();break;
 case 'range':s.days=i;filterChanged(true);break;
 case 'region':s.zone=i;filterChanged(true);break;
 case 'kind':s.kind=i;if(i===0)clearFilter();filterChanged();break;
 case 'clear':clearFilter();filterChanged();break;
 case 'isolate':s.zone=d.zone;filterChanged();break;
 case 'zone':zonePanel(i);break;
 case 'band':bandPanel(i);break;
 case 'archive':listPanel(filtered()?'筛选档案':'全部档案',shown.slice());break;
  case 'note':if(desktop)go('desktop',i===4?'promise':'note');break;

 case 'console':case 'help':openPanel({type:'console',title:'控制台',tab:a==='help'?3:0});break;
 case 'ctab':d.tab=i;paintPanel();break;
 case 'speed':s.speed=i;if(!i){s.auto=false;if(tr){tr.running=false;tr.step=tr.matches.length}} refreshLook();break;
 case 'theme':if(Object.hasOwn(classicPapers,v)){s.theme=v;refreshLook()}break;
  case 'entrance':selectEntrance(v);break;
  case 'tryEntrance':tryEntrance();break;
 case 'zoom':zoom(i);break;
 case 'fit':if(plane){if(plane.orbit)s.orbitShift=0;Object.assign(plane.cam,cam());adjustCamera()}break;
 case 'picked':if(s.selected)detail(s.selected,shown);break;
 case 'entry':detail(i,d?.displayed||(s.page===1?timeSlice:s.page===3?shown.filter(r=>r.age===s.moodAge):shown));break;
 case 'next':changeRecord(i);break;
 case 'related':detail(i,shown.filter(r=>r.topic===rec(i).topic));break;
 case 'locate':locate(i);break;
 case 'search':searchPanel();break;
 case 'clearInput':case 'sample':d.query=a==='sample'?examples[i]:'';$('input',body).value=d.query;refreshResults();if(!mobile())$('input',body).focus();break;
 case 'run':runQuery(d.query,s.page===0);break;
  case 'otherRun':runQuery(d.query,s.page!==0);break;
 case 'reverse':d.reverse=!d.reverse;refreshResults();break;
 case 'explain':openPanel({type:'explain',title:'排序依据'});break;
  case 'trace':defaultTrace();break;
 case 'step':traceStep(tr.step+i);break;
 case 'again':replay();break;
 case 'toggleTrace':if(!s.speed)traceStep(tr.matches.length);else if(tr.running){tr.running=false;traceUI()}else if(tr.step>=tr.matches.length)replay();else traceStep(Math.max(1,tr.step),true);break;
 case 'only':tr.only=!tr.only;traceUI();break;
 case 'hit':
   if(i>=tr.step){traceStep(i+1,tr.running);paint()}
   detail(tr.matches[i].r.id,tr.matches.map(q=>q.r));break;
 case 'endTrace':s.trace=null;s.selected=0;render();break;
 case 'history':openPanel({type:'history',title:'历史轮次'});break;
 case 'round':if(s.page===0)showAtlasRound(s.history[i]);else showRound(s.history[i]);break;
  case 'clearHistory':clearLocalHistory();break;
 case 'future':s.horizon=130;s.trace=null;s.auto=false;s.cams[2]=cam();page(2);break;
 case 'day':setDay(i);break;
 case 'forecast':if(s.auto){s.auto=false;scaleUI()}else if(!s.speed){setDay(s.horizon<130?Math.min(130,s.horizon+30):0)}else{setDay(s.horizon===130?0:s.horizon);s.auto=true;forecastAt=performance.now();scaleUI()}break;
 case 'date':s.date=i;s.selected=0;render();break;
 case 'unit':s.unit=i;render();break;
 case 'older':moveDate(1);break;
 case 'newer':moveDate(-1);break;
 case 'latest':moveDate(-10000);break;
 case 'period':s.period=i;renderMood();break;
  case 'axis':s.axis=i;renderMood();$(`[data-a="axis:${i}"]`,view)?.focus({preventScroll:true});break;
 case 'mday':s.moodAge=i;s.selected=0;renderMood();break;
 case 'moveday':{const ages=observedAges();s.moodAge=ages[clamp(ages.indexOf(s.moodAge)+i,0,ages.length-1)];s.selected=0;renderMood();break}
 case 'showDay':s.date=s.moodAge;s.unit=0;page(1);break;
 }
}
function renderMood(){const y=view.scrollTop;render();view.scrollTop=y}
// Transient hover never survives a selection, navigation or scroll (touch browsers keep :hover sticky).
function clearHoverUI(){hovered=null;invalidate();tip.hidden=true;tipKey='';activeZone=-1;if(plane){plane.pointer=null;plane.el.style.cursor='';if(plane.orbit)paint()}for(const el of $$('.lit'))el.classList.remove('lit');surface.classList.add('no-hover')}
surface.classList.add('no-hover');
listen(surface,'pointermove',e=>{
 if(e.pointerType==='mouse'&&!e.buttons)surface.classList.remove('no-hover');else surface.classList.add('no-hover');
},{capture:true,passive:true});
listen(surface,'wheel',e=>{
 if($('.scroll',e.target)||e.target.closest('#view.long,.dates,.traceList,.side'))clearHoverUI();else surface.classList.remove('no-hover');
},{capture:true,passive:true});
listen(surface,'scroll',e=>{if(e.target instanceof Element)clearHoverUI()},true);
listen(surface,'pointerout',e=>{if(!e.relatedTarget)clearHoverUI()});
listen(window,'blur',clearHoverUI);
listen(surface,'pointerdown',e=>{
 surface.classList.add('no-hover');const el=e.target.closest('[data-a]');if(!el||el.disabled||el.closest('#menu'))return;clearHoverUI();
},{capture:true});
listen(surface,'click',e=>{
 if(e.target===layer){
   if(s.panel?.type==='failures'&&(s.panel.busy||s.panel.draft||e.detail>1))return
   dismissSheet();return
 }
 const el=e.target.closest('[data-a]');
 if(!el){if(!menu.contains(e.target))hideMenu();return}
 if(!el.disabled&&(!s.panel||sheet.contains(el))){action(el.dataset.a,el);if(e.detail>0&&!el.matches('.search')){el.blur();if(!s.panel&&!shadow.activeElement)surface.focus({preventScroll:true})}}
});
listen(surface,'change',e=>{const key=e.target.dataset.setting;if(['labels','grain','scatter'].includes(key)){s[key]=e.target.checked;refreshLook()}});
listen(surface,'keydown',e=>{
 if(e.isComposing||e.ctrlKey||e.metaKey||e.altKey)return;
 const key=e.key,field=e.target.matches('input,textarea,select,[contenteditable=true]');
 if(key==='Escape'){
  e.preventDefault();if(s.panel)back();else if(!menu.hidden)hideMenu();else if(surface.classList.contains('immersive'))fullscreen();else if(s.page===2&&s.trace){action('endTrace')}else{if(!s.selected&&s.page===0)atlasRecall.clear();s.selected=0;floatLabel();orbitPick();clearHover()}return;
 }
 if(s.panel&&key==='Tab'){
  const focus=$$('button:not(:disabled),input,textarea,select,[tabindex="0"]',sheet).filter(el=>el.getClientRects().length);
  if(!focus.length){e.preventDefault();sheet.focus({preventScroll:true});return}
  if(e.shiftKey&&(shadow.activeElement===sheet||shadow.activeElement===focus[0])){e.preventDefault();focus.at(-1)?.focus()}
  else if(!e.shiftKey&&(shadow.activeElement===sheet||shadow.activeElement===focus.at(-1))){e.preventDefault();focus[0]?.focus()}return;
 }
 if(field||e.defaultPrevented)return;
 if(s.panel){if(key==='ArrowLeft'||key==='ArrowRight')changeRecord(key==='ArrowLeft'?-1:1);return}
 if(e.target.matches('.axis')&&(key==='Enter'||key===' ')){e.preventDefault();action(e.target.dataset.a,e.target);return}
 if(key==='/'){e.preventDefault();searchPanel()}
 else if(['1','2','3','4'].includes(key))page(+key-1);
 else if(key==='0'&&plane)action('fit');
 else if(plane&&['+','=','-','_'].includes(key)){e.preventDefault();zoom(key==='-'||key==='_'?-1:1)}
 else if(s.page===1&&(key==='ArrowLeft'||key==='ArrowRight'))moveDate(key==='ArrowLeft'?1:-1);
 else if(s.page===2&&key===' '&&!e.target.matches('button')){e.preventDefault();action(s.trace?'toggleTrace':'forecast')}
});
function reflow(){cancelAnimationFrame(resizeFrame);resizeFrame=requestAnimationFrame(()=>{
 const y=view.scrollTop;hideMenu();render();view.scrollTop=y;if(s.panel)dock();
})}
listen(window,'resize',reflow);listen(document,'fullscreenchange',()=>{fullIcon();reflow()});
// The graph has one clock, independent of the one-shot sheet animation. A
// static graph sleeps entirely between inputs, without reducing canvas DPI.
let graphFrame=null;
function invalidate(){dirty=true;syncGraph()}
function syncGraph(){
 const awake=plane&&(!s.panel||orbitDetail())&&!document.hidden&&(dirty||s.speed>0&&(!plane.orbit||!plane.drag));
 if(awake){
  if(graphFrame===null)graphFrame=requestAnimationFrame(frame);
 }else{
  if(graphFrame!==null)cancelAnimationFrame(graphFrame);
  graphFrame=null;lastTime=0;
 }
}
function frame(now){
 graphFrame=null;
 if(document.hidden||!plane||s.panel&&!orbitDetail()){lastTime=0;return}
 const dt=lastTime?clamp(now-lastTime,0,100):0;lastTime=now;
 const live=s.speed&&!plane.drag&&(plane.orbit||!hovered&&activeZone<0);
 const scanning=!plane.orbit&&menu.hidden&&!plane.drag&&atlasRecall.active(dt);
 if(live)t+=s.speed*dt/1000;
 if(s.page===2&&s.speed){
  if(!plane.drag&&s.trace?.running&&now-stepAt>=stepMs())traceStep(s.trace.step+1,true);
  else if(!plane.drag&&!hovered&&s.auto&&now-forecastAt>=83/s.speed){forecastAt=now;setDay(s.horizon+1,true)}
 }
 if(dirty||((live||scanning||(plane.orbit&&s.trace?.running))&&now-lastFrame>=(plane.orbit?15:30))){
  lastFrame=now;paint();
 }
 syncGraph();
}
listen(document,'visibilitychange',syncGraph);

// 3.8 · The ordinary dots are a view of real records, not part of the dust.
// Each branch gets its own stable, progressively finer ordering. Work in
// material coordinates, so a turn never shuffles the identities on screen.
function paperFieldOrder(){
 const groups=new Map(),order=[];
 for(const r of shown){
  const at=atlasDots.get(r.id),key=r.zone*2+at.b;
  if(!groups.has(key))groups.set(key,[]);
  groups.get(key).push({r,at,u:at.x,dy:at.y-traceY(at.x,at.b),room:Infinity});
 }
 for(const group of groups.values()){
  const zone=group[0].r.zone,quota=[12,27,25,21,12,9,12][zone];
  let next=0,rank=0;
  while(group.length && rank<quota*6){
   const q=group.splice(next,1)[0];
   q.level=(rank+++.25)/quota;order.push(q);
   let best=-1;
   for(let i=0;i<group.length;i++){
    const a=group[i];
    a.room=Math.min(a.room,(a.u-q.u)**2+.58*(a.dy-q.dy)**2);
    if(a.room>best){best=a.room;next=i}
   }
  }
 }
 return order.sort((a,b)=>a.level-b.level||a.r.id-b.r.id);
}

function paperFieldEdges(p){
 const box=rectFor(p.el);
 return ['#title','#viewtools','.legend','.mb-review-node'].map(key=>{
  const b=rectFor($(key));
  return {x:b.left-box.left+b.width/2,y:b.top-box.top+b.height/2,w:b.width,h:b.height};
 });
}

function placePaperPoints(p){
 const {w,h,cam,compact}=p,k=Math.sqrt(cam.k);
 const factor=(compact?.61:clamp(w/1600,.78,1.5))*k;
 const current=atlasRecall.current;
 const rows=current?current.matches.slice(0,current.keep).map(m=>m.r).filter(r=>p.members.has(r.id)):[];
 const picked=rec(s.selected);
 if(picked&&p.members.has(picked.id)&&!rows.includes(picked))rows.push(picked);
 // Resolve leaders and reserve the hit rings first, even before a scan gets
 // there. A sampled dot can never take the seat of a search result.
 p.points=rows.map(r=>{
  const q=atlasDots.get(r.id),[x,y]=p.screen(q.material);
  return {r,x,y,u:q.x,radius:Math.max(1.1,q.radius*factor),color:p.accent};
 });
 settleMarks(p,current);
 const reserved=new Set(rows.map(r=>r.id)),locks=p.points.slice();
 const span=compact?p.matrix[1]:p.matrix[0];
 const budget=clamp(span,.35,1.18)*cam.k**.82;
 const size=(compact?.78:clamp(w/1600,.85,1.36))*k;
 const gap=compact?12:clamp(w/115,11,18),fade=compact?5:7;
 const obstacles=p.fieldEdges.slice(),centres=[];
 for(const h of p.hubs)if(h.leader)obstacles.push({x:h.lx,y:h.ly,w:h.w,h:h.h});
 for(const a of p.field){
  if(a.level>budget)break;
  const {r,at,u}=a;
  if(reserved.has(r.id))continue;
  const [x,y]=p.screen(at.material),recent=r.zone===3;
  const radius=clamp((at.radius*.93+(recent?.52:.3))*size,compact?1.52:1.65,5.1);
  let room=Math.min(x,y,w-x,h-y)-radius-3;
  if(room<=0)continue;
  for(const b of obstacles)room=Math.min(room,Math.max(abs(x-b.x)-b.w/2,abs(y-b.y)-b.h/2)-radius-9);
  for(const b of p.hubs)room=Math.min(room,hypot(x-b.x,y-b.y)-b.edge-radius-4);
  for(const b of locks)room=Math.min(room,hypot(x-b.x,y-b.y)-Math.max(gap+3,b.radius+radius+11));
  // Reserve centres in the same order even while they fade at a crossing.
  // Decoupling opacity from priority prevents neighbours popping in and out.
  for(const b of centres)room=Math.min(room,hypot(x-b.x,y-b.y)-Math.max(gap,radius+b.radius+7));
  centres.push({x,y,radius});
  const v=clamp(room/fade,0,1),alpha=v*v*(3-2*v);
  if(alpha<.16)continue;
  p.points.push({r,x,y,u,radius,base:true,alpha,color:recent?p.accent:p.ink});
 }
}

function drawPaperField(p){
 const c=p.c,scanning=!!atlasRecall.current;
 c.save();
 for(const q of p.points){
  if(!q.base)continue;
  const {r,x,y,radius,color}=q;
  const focus=activeZone<0?1:r.zone===activeZone?1:.32;
  const tone=r.zone===3?.99:radius<2?.8:.93;
  const opacity=q.alpha*focus*(scanning?.61:1);
  c.globalAlpha=opacity;dot(c,x,y,radius+.82,p.paper);
  c.globalAlpha=opacity*tone;dot(c,x,y,radius,color);
 }
 c.restore();
}

function drawAtlasSelection(p){
 drawPaperField(p);atlasRecall.draw(p);
 const picked=s.selected||hovered;
 if(!picked)return;
 const q=p.points.find(q=>q.r.id===picked);
 if(!q)return;
 const lit=atlasRecall.lit.includes(picked);
 const rad=Math.max(8,q.radius+5);
 if(!lit)dot(p.c,q.x,q.y,rad-3,p.accent,p.paper,1.6);
 dot(p.c,q.x,q.y,rad+(lit?4:1),null,p.accent,1.3);
}
const recallInk = (() => {
  const blue='#1558e8', sky='#237aff', white='#ffffff', tau=2*Math.PI;
  const gain=p => p.compact ? .84 : Math.min(1.45,Math.max(.94,p.w/1650));
  const disc=(c,x,y,r,col,a=1,stroke=0)=>{
    c.globalAlpha=a; c.beginPath();c.arc(x,y,r,0,tau);
    if(stroke){c.strokeStyle=col;c.lineWidth=stroke;c.stroke()}
    else{c.fillStyle=col;c.fill()}
  };
  function glow(c,x,y,r,power){
    const g=c.createRadialGradient(x,y,r*.14,x,y,r);
    g.addColorStop(0,'rgba(22,104,255,.58)');g.addColorStop(.4,'rgba(39,127,255,.34)');
    g.addColorStop(.72,'rgba(51,140,255,.105)');g.addColorStop(1,'rgba(65,136,255,0)');
    disc(c,x,y,r,g,power);
  }
  // The two moving nibs are brighter than the settled ink. Limit the tail in
  // both time and arc length so it reads as a point, never as an extra strand.
  function scan(c,p,ms,head,at,smooth,span){
    if(ms<=0||ms>=span||head(ms)===null)return;
    const k=gain(p),a=smooth(0,100,ms)*(1-smooth(span-180,span,ms));
    c.save();c.lineJoin=c.lineCap='round';
    for(let b=0;b<=1;b++){
      const now=head(ms)*1600,stop=at(p,now,b);if(!stop)continue;
      const [x,y]=stop;
      const distance=Math.max(13,Math.min(63,(head(ms)-head(Math.max(0,ms-145)))*1600));
      const path=[];
      for(let j=0;j<=22;j++)path.push(at(p,Math.max(0,now-distance*(1-j/22)),b));
      for(const [width,opacity,tone] of [[5.4,.72,'#f9fcff'],[3,.25,'#61a3ff'],[1.77,1,blue]]){
        c.strokeStyle=tone;
        for(let j=1;j<path.length;j++){
          const v=j/22;c.lineWidth=k*width*(.22+.78*v);c.globalAlpha=a*opacity*v**1.24;
          c.beginPath();c.moveTo(...path[j-1]);c.lineTo(...path[j]);c.stroke();
        }
      }
      glow(c,x,y,18*k,a);disc(c,x,y,6.4*k,white,.93*a);
      disc(c,x,y,5.25*k,blue,a);disc(c,x,y,3.55*k,sky,a);
      disc(c,x,y,2.22*k,white,a);
    }
    c.restore();
  }
  function marks(c,p,hits,ms,route){
    const k=gain(p),ages=new Map(route.map(e=>[e.id,ms-e.at]));
    c.save();
    for(const q of hits){
      const age=ages.get(q.r.id),pulse=Math.exp(-Math.max(0,age-55)/192);
      const x=q.x,y=q.y, r=Math.max(q.radius+5.35,7.55*k)*(1+.10*pulse);
      glow(c,x,y,r*(2.02+.54*pulse),.58+.38*pulse);
      disc(c,x,y,r+1.28*k,'#fbfdff',.94);
      disc(c,x,y,r,blue,1,1.52*k);
      disc(c,x,y,r*.542,blue);
      disc(c,x,y,r*.415,sky,.97);
      disc(c,x,y,r*(.16+.115*pulse),white,1);
    }
    c.restore();

  }
  return {scan,marks};
})();
const atlasRecall = (() => {
  'use strict';

  const TOTAL = 3300, SWEEP = 3020, HIT_END = 2740, FIRST = 260, GAP = 150;
  const RIPPLE = 560, BURST = 560, TAU = Math.PI * 2;
  const BLUE = '#194dd6';

  let round = null, items = [], schedule = null;
  let paintedIds = [], awaitingFrame = false;
  let phase = 'idle', elapsed = 0, finalPainted = true;

  const isNum = v => typeof v === 'number' && Number.isFinite(v);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const smooth = (a, b, v) => {
    const t = clamp((v - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  };
  const state = () => typeof s !== 'undefined' && s && typeof s === 'object' ? s : null;
  function speed() {
    const st = state();
    return st && isNum(st.speed) ? Math.max(0, st.speed) : 1;
  }
  
  function spread() {
    const st = state();
    if (!st || typeof st.scatter === 'undefined') return 1;
    if (st.scatter === false || st.scatter === null || st.scatter === 0) return 0;
    if (st.scatter === true) return 1;
    return isNum(st.scatter) ? Math.max(0, st.scatter) : 1;
  }
  const idOf = q => q && q.r ? q.r.id : undefined;
  function livePoints(p) {
    const live = new Map();
    if (p && Array.isArray(p.points)) {
      for (const q of p.points) {
        const id = idOf(q);
        if (isNum(id)) live.set(id, q);
      }
    }
    return live;
  }
  function paperPoint(p, u, b) {
    if (typeof p.atPoint !== 'function') return null;
    const v = p.atPoint(clamp(u, 0, 1600), b, 0);
    return v && isNum(v[0]) && isNum(v[1]) ? v : null;
  }
  function dotOf(id) {
    return typeof atlasDots !== 'undefined' && atlasDots && typeof atlasDots.get === 'function'
      ? atlasDots.get(id) || null : null;
  }

  // 以建立时序那一帧为准。只排前 keep 项；原 matches、record 与相关度都原样保留。
  // 横排看实时 CSS x，竖排看 y；不在 p.points 时把 atlasDots.x 经 atPoint 映到屏幕轴。
  function lockSchedule(p) {
    if (schedule || !round || !p) return;
    const compact = !!p.compact, live = livePoints(p);
    const entries = items.map((m, index) => {
      const id = m && m.r ? m.r.id : undefined;
      const entry = { id, index, at: Infinity, pos: null, axis: null };
      if (!isNum(id)) return entry;
      const q = live.get(id), axis = q ? (compact ? q.y : q.x) : null;
      if (q && isNum(q.x) && isNum(q.y) && isNum(axis)) {
        entry.axis = axis;
        if (isNum(q.u)) {
          entry.pos = clamp(q.u / 1600, 0, 1);
        } else {
          // 兼容未附 u 的旧点位：优先取图纸横向位置；再退回中轴投影求归一化位置。
          const dot = dotOf(id);
          if (dot && isNum(dot.x)) entry.pos = clamp(dot.x / 1600, 0, 1);
          else {
            const a = paperPoint(p, 0, 0), z = paperPoint(p, 1600, 0), k = compact ? 1 : 0;
            if (a && z && Math.abs(z[k] - a[k]) > 1e-7) {
              entry.pos = clamp((axis - a[k]) / (z[k] - a[k]), 0, 1);
            }
          }
        }
        return entry.pos === null ? entry : (entry.pos = clamp(entry.pos, 0, 1), entry);
      }
      const dot = dotOf(id);
      if (dot && isNum(dot.x)) {
        const mapped = paperPoint(p, dot.x, 0);
        if (mapped) {
          entry.axis = compact ? mapped[1] : mapped[0];
          entry.pos = clamp(dot.x / 1600, 0, 1);
        }
      }
      return entry;
    });

    const route = entries.filter(e => e.pos !== null)
      .sort((a, b) => a.axis - b.axis || a.index - b.index);
    const last = route.length - 1;
    if (last >= 0) {
      const gap = last ? Math.min(GAP, (HIT_END - FIRST) / last) : 0;
      const travel = Math.max(0, HIT_END - FIRST - last * gap);
      for (let i = 0; i <= last; i++) {
        // 每段 = 最小可见间隔 + 按距左纸边的点距分配的时间；扫描不停在末点。
        // 不按末点归一化：单点、偏左的末点更早到达，余下时间继续扫向右纸边。
        route[i].at = FIRST + travel * route[i].pos + i * gap;
      }
    }
    schedule = { entries, route };
  }

  // 扫描头从左纸边 0 出发，按锁定时间逐个经过命中位置，最后走完右纸边 1600。
  // 两枚亮点共用这一纸面参数；屏幕位置每帧从 p.atPoint 重新取，因此随转动而游走。
  function headPos(t) {
    if (!schedule || !schedule.route.length) return null;
    if (t <= 0) return 0;
    if (t >= SWEEP) return 1;
    let prevT = 0, prevU = 0;
    for (const e of schedule.route) {
      if (t <= e.at) {
        const span = e.at - prevT;
        return span > 1e-6 ? prevU + (e.pos - prevU) * (t - prevT) / span : e.pos;
      }
      prevT = e.at;
      prevU = e.pos;
    }
    return prevT < SWEEP ? prevU + (1 - prevU) * (t - prevT) / (SWEEP - prevT) : 1;
  }

  function resetTime() {
    schedule = null;
    paintedIds = [];
    elapsed = 0;
    finalPainted = false;
    if (speed() === 0) {
      awaitingFrame = false;
      elapsed = TOTAL;
      phase = 'done';
    } else {
      awaitingFrame = true;
      phase = 'running';
    }
  }
  function clear() {
    round = null;
    items = [];
    schedule = null;
    paintedIds = [];
    awaitingFrame = false;
    elapsed = 0;
    phase = 'idle';
    finalPainted = true;
  }
  function start(next) {
    if (!next || !Array.isArray(next.matches)) { clear(); return; }
    const k = Number(next.keep), keep = isNum(k) ? clamp(Math.floor(k), 0, next.matches.length)
      : k === Infinity ? next.matches.length : 0;
    if (!keep) { clear(); return; }
    round = next;
    items = next.matches.slice(0, keep);
    resetTime();
  }
  function replay() {
    if (!round) return;
    resetTime();
  }
  function active(dt) {
    if (!round || phase === 'idle') return false;
    if (phase === 'running') {
      const factor = speed();
      if (factor === 0) {
        elapsed = TOTAL;
        phase = 'done';
        awaitingFrame = false;
        finalPainted = false;
        return true;
      }
      // 首次 draw 才是 t=0；在主循环中即使主动作已过，第一帧仍保持无点亮。
      if (awaitingFrame) return true;
      if (isNum(dt) && dt > 0) elapsed = Math.min(TOTAL, elapsed + dt * factor);
      if (elapsed >= TOTAL) {
        phase = 'done';
        finalPainted = false;
      }
      return true;
    }
    // 收尾帧仍请求主循环绘制一次；之后不必醒来，常态重绘仍会叠上随转的环。
    return phase === 'done' && !finalPainted;
  }


  function ringR(q, compact) {
    return Math.max((isNum(q.radius) ? q.radius : 0) + (compact ? 4.3 : 4.9),
      compact ? 6.45 : 7.25);
  }
  function strokeWave(c, x, y, r, alpha, width) {
    c.globalAlpha = alpha;
    c.strokeStyle = BLUE;
    c.lineWidth = width;
    c.beginPath(); c.arc(x, y, Math.max(0.1, r), 0, TAU); c.stroke();
  }
  const noise = (seed, j, k) => {
    let x = Math.imul((seed | 0) ^ Math.imul(j + 1, 0x9e3779b1) ^ Math.imul(k + 1, 0x85ebca6b), 0x27d4eb2d);
    x ^= x >>> 15;
    x = Math.imul(x, 0x2c1b3c6d);
    x ^= x >>> 12;
    return (x >>> 0) / 4294967296;
  };

  // 涟漪和蓝点只属于该轮真实到达的点。位形使用固定种子，位置始终取当帧 q.x / q.y。
  function drawBurst(c, e, x, y, baseR, age) {
    const strength = spread();
    if (!(strength > 0)) return;
    const gain = Math.min(1.25, Math.max(0.2, strength));
    const seed = (Math.floor(Math.abs(e.id) * 8191) + e.index * 131 + Math.floor((Math.abs(e.id) % 1) * 997)) >>> 0;
    const full = 8;
    const count = strength >= 1 ? full : Math.max(1, Math.round(full * strength));
    for (let j = 0; j < count; j++) {
      const delay = noise(seed, j, 1) * 42, a = age - delay, life = BURST * (0.66 + 0.28 * noise(seed, j, 2));
      if (a <= 0 || a >= life) continue;
      const t = a / life, ease = 1 - Math.pow(1 - t, 2.25);
      const angle = (j + 0.5 * (noise(seed, j, 3) - 0.5)) * TAU / count
        + (noise(seed, j, 4) - 0.5) * 0.42 + (t - 0.2) * (noise(seed, j, 5) - 0.5) * 0.46;
      const reach = ((9.5) + noise(seed, j, 6) * (8.5)) * gain;
      const r = baseR + (1.25) + reach * ease;
      const size = (0.68) + noise(seed, j, 7) * (0.78);
      c.globalAlpha = gain * 0.82 * Math.pow(1 - t, 1.2) * smooth(0, 0.14, t);
      c.fillStyle = BLUE;
      c.beginPath(); c.arc(x + Math.cos(angle) * r, y + Math.sin(angle) * r, size, 0, TAU); c.fill();
    }
  }
  function drawRipples(c, p, live, now) {
    if (!schedule) return;
    for (const e of schedule.route) {
      const q = live.get(e.id), age = now - e.at;
      if (!q || !isNum(q.x) || !isNum(q.y) || age < 0) continue;
      const baseR = ringR(q, !!p.compact);
      if (age < RIPPLE) {
        const t = age / RIPPLE, out = 1 - Math.pow(1 - t, 2.2);
        strokeWave(c, q.x, q.y, baseR + 1.3 + (12.5) * out,
          (0.56) * Math.pow(1 - t, 1.6), (1.12) * (1 - 0.55 * t));
        {
          const t2 = (t - 0.14) / 0.86;
          if (t2 > 0) strokeWave(c, q.x, q.y, baseR + 1.8 + 10.8 * (1 - Math.pow(1 - t2, 2.2)),
            0.30 * Math.pow(1 - t2, 1.8), 0.72 * (1 - 0.5 * t2));
        }
      }
      if (age < BURST) drawBurst(c, e, q.x, q.y, baseR, age);
    }
  }


  function draw(p) {
    if (!p || !p.c || !Array.isArray(p.points)) return;
    if (!round || phase === 'idle') return;
    if (phase === 'running' && speed() === 0) {
      elapsed = TOTAL;
      phase = 'done';
      awaitingFrame = false;
      finalPainted = false;
    }
    if (phase === 'running' && awaitingFrame) {
      awaitingFrame = false;
      elapsed = 0;
    }
    if (!schedule) lockSchedule(p);
    const live = livePoints(p), c = p.c, done = phase === 'done';
    const targets = [], seen = new Set();
    if (schedule) {
      for (const e of schedule.route) {
        if (!done && elapsed < e.at) continue;
        const q = live.get(e.id);
        if (!q || !isNum(q.x) || !isNum(q.y) || seen.has(e.id)) continue;
        seen.add(e.id);
        targets.push(q);
      }
    }
    c.save();
    try {
      if (!done) drawRipples(c, p, live, elapsed);
      if (!done) recallInk.scan(c,p,elapsed,headPos,paperPoint,smooth,SWEEP);
      recallInk.marks(c,p,targets,elapsed,schedule.route);
    } finally {
      c.restore();
    }
    paintedIds = targets.map(q => q.r.id);
    if (done) finalPainted = true;
  }

  return {
    start, clear, replay, active, draw,
    get current() { return round; },
    get lit() { return paintedIds.slice(); },
    get phase() { return phase; },
    get duration() { return TOTAL; }
  };
})();

/* 纸上双线 · 点线引入 / helix-outline — drop-in, no dependencies.
   Integrate the hooks at the end of the existing script:
     paintPanel(): … existing dock(), unfold … inkMotion.panel();
     showMenu():    … position menu … inkMotion.menu(trigger);
     render(anim):  … existing paint() … if (anim) inkMotion.page();
   The hooks keep their DOM and accessibility behaviour intact. */
const inkMotion = (() => {
  'use strict';
  const BASE = 660, NS = 'http://www.w3.org/2000/svg';
  const T = { dot: .13, ring: .19, routeA: .045, routeB: .33, frameA: .33, frameB: .78, echoB: .82, fadeA: .85, fadeB: 1 };
  const trail = { intent: null, skipRefresh: false, active: null, serial: 0 };
  const clamp01 = v => Math.max(0, Math.min(1, v));
  const easeOut = v => 1 - Math.pow(1 - v, 3);
  const smooth = v => { v = clamp01(v); return v * v * (3 - 2 * v); };
  const num = v => String(Math.round(v * 100) / 100);
  const point = (x, y) => ({ x, y });
  const centerOf = r => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
  const motionOff = kind => reduced.matches || (kind!=='panel' && !s.speed);
  function intent(action, x, y, pointer = false) {
    trail.intent = { action: String(action || ''), x, y, pointer, time: performance.now() };
  }
  function remember(el, x = 0, y = 0, pointer = false, action = '') {
    if (!(el instanceof Element) || el.disabled) return;
    const r = rectFor(el);
    if (r.width < .5 || r.height < .5) return;
    const c = centerOf(r), hit = pointer && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    intent(action || el.dataset?.a || '', hit ? x : c.x, hit ? y : c.y, hit);
  }
  function skipAction(a) {
    return a === 'speed' || a.startsWith('speed:') || a === 'theme' || a.startsWith('theme:');
  }

  // Capture only the origin; the original handlers still perform every action.
  listen(surface,'pointerdown', e => {
    if (!e.isPrimary || e.button !== 0) return;
    const host = e.target instanceof Element ? e.target : null;
    if (!host) return;
    if (reduced.matches) { stop(); trail.intent = null; return; }
    if (host instanceof HTMLCanvasElement && host.closest('#plane')) {
      if (plane && plane.drag === null) intent('', localX(e), localY(e), true);
      return;
    }
    const el = host.closest('[data-a]');
    if (el) remember(el, localX(e), localY(e), true);
  }, true);
  listen(surface,'click', e => {
    const el = e.target instanceof Element ? e.target.closest('[data-a]') : null;
    if (el && !el.disabled) remember(el, localX(e), localY(e), e.detail > 0 && (localX(e) || localY(e)));
  }, true);
  listen(surface,'change', e => {
    if (e.target instanceof HTMLElement && ['labels', 'grain', 'scatter'].includes(e.target.dataset.setting)) {
      if (s.speed > 0) trail.skipRefresh = true;
      trail.intent = null;
    }
  }, true);
  listen(surface,'keydown', e => {
    if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    const key = e.key, target = e.target instanceof Element ? e.target : null;
    const field = !!target?.matches('input,textarea,select,[contenteditable=true]');
    if (key === 'Escape' && s.panel && s.stack.length) {
      const el = $('[data-a="back"]', sheet);
      if (el) remember(el);
      return;
    }
    if (s.panel && (key === 'ArrowLeft' || key === 'ArrowRight')) {
      const el = $(`[data-a="next:${key === 'ArrowLeft' ? -1 : 1}"]`, sheet);
      if (el && !el.disabled) remember(el);
      return;
    }
    if (s.panel && key === 'Enter' && target?.matches('input[type=search]')) {
      remember(target);
      return;
    }
    if (s.panel || field) return;
    if (key === '/') {
      const el = $('.headtools [data-a="search"]');
      if (el) remember(el, 0, 0, false, 'search');
    } else if (/^[1-4]$/.test(key)) {
      const el = $('nav button[data-a="page:' + (+key - 1) + '"]');
      if (el) remember(el, 0, 0, false, 'page');
    }
  }, true);

  listen(window,'resize', () => stop(), { passive: true });
  listen(document,'fullscreenchange', () => stop());
  listen(document,'visibilitychange', () => { if (document.hidden) stop(); });
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  if (reduced.addEventListener) listen(reduced,'change', () => { if (reduced.matches) stop(); });
  if (typeof MutationObserver !== 'undefined') {
    const observer = new MutationObserver(() => {
      const a = trail.active;
      if (!a) return;
      if (a.kind === 'panel' && (layer.hidden || !sheet.isConnected)) stop(a);
      if (a.kind === 'menu' && (menu.hidden || !menu.isConnected)) stop(a);
    });
    signal.addEventListener('abort',()=>observer.disconnect(),{once:true});observer.observe(layer, { attributes: true, attributeFilter: ['hidden'] });
    observer.observe(menu, { attributes: true, attributeFilter: ['hidden'] });
  }
  surface.classList.add('ink-motion');

  function el(tag, attrs = {}) {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    return n;
  }
  function path(d, cls) {
    const n = el('path', { d, class: cls, pathLength: 1 });
    n.style.strokeDasharray = '1';
    n.style.strokeDashoffset = '1';
    return n;
  }
  function polylineD(pts) {
    return pts.map((p, i) => (i ? 'L' : 'M') + num(p.x) + ' ' + num(p.y)).join(' ');
  }
  // An orthogonal, three-stroke survey leader; no target content is moved.
  function leader(s, p) {
    const dx = p.x - s.x, dy = p.y - s.y, len = Math.hypot(dx, dy);
    if (len < 1.5) return [s, p];
    if (Math.abs(dx) > Math.abs(dy) * 1.8) {
      const x = s.x + dx * .5;
      return [s, point(x, s.y), point(x, p.y), p];
    }
    const y = s.y + dy * .5;
    return [s, point(s.x, y), point(p.x, y), p];
  }
  function boundary(s, rect) {
    const { left: l, top: t, right: r, bottom: b, width: w, height: h } = rect;
    const inside = s.x > l && s.x < r && s.y > t && s.y < b;
    if (!inside) {
      const dx = l + w / 2 - s.x, dy = t + h / 2 - s.y;
      let tx = Infinity, ty = Infinity;
      if (dx > 0 && s.x < l) tx = (l - s.x) / dx;
      else if (dx < 0 && s.x > r) tx = (r - s.x) / dx;
      if (dy > 0 && s.y < t) ty = (t - s.y) / dy;
      else if (dy < 0 && s.y > b) ty = (b - s.y) / dy;
      const u = Math.min(1, tx, ty);
      if (Number.isFinite(u)) return point(Math.max(l, Math.min(r, s.x + dx * u)), Math.max(t, Math.min(b, s.y + dy * u)));
    }
    const edges = [s.y - t, r - s.x, b - s.y, s.x - l];
    const side = edges.indexOf(Math.min(...edges));
    return side === 0 ? point(s.x, t) : side === 1 ? point(r, s.y) : side === 2 ? point(s.x, b) : point(l, s.y);
  }
  // The two strokes start at the end of the leader and meet on the opposite
  // side of the frame. Do not paint a copy offset over the page's typography.
  function frameTrace(rect, entry) {
    const l = rect.left, t = rect.top, r = rect.right, b = rect.bottom, w = r - l, h = b - t, mx = (l + r) / 2, my = (t + b) / 2;
    let p = point(Math.max(l, Math.min(r, entry.x)), Math.max(t, Math.min(b, entry.y)));
    const sides = [Math.abs(p.y - t), Math.abs(p.x - r), Math.abs(p.y - b), Math.abs(p.x - l)];
    const side = sides.indexOf(Math.min(...sides));
    let clockwise, next;
    if (side === 0) { p.y = t; clockwise = p.x > mx; next = clockwise ? 'TR' : 'TL'; }
    else if (side === 1) { p.x = r; clockwise = p.y > my; next = clockwise ? 'BR' : 'TR'; }
    else if (side === 2) { p.y = b; clockwise = p.x <= mx; next = clockwise ? 'BL' : 'BR'; }
    else { p.x = l; clockwise = p.y <= my; next = clockwise ? 'TL' : 'BL'; }
    const C = { TL: point(l, t), TR: point(r, t), BR: point(r, b), BL: point(l, b) };
    const order = clockwise ? ['TL', 'TR', 'BR', 'BL'] : ['TL', 'BL', 'BR', 'TR'];
    const start = order.indexOf(next), cycle = order.map(k => C[k]);
    const meet=point(2*mx-p.x,2*my-p.y);
    return [[p,cycle[start],cycle[(start+1)%4],meet],
            [p,cycle[(start+3)%4],cycle[(start+2)%4],meet]];
  }
  function cornerMarks(rect) {
    const l = rect.left, t = rect.top, r = rect.right, b = rect.bottom;
    const d = Math.max(5.5, Math.min(9.5, Math.min(rect.width, rect.height) * .041));
    return [
      `M${num(l)} ${num(t + d)} V${num(t)} H${num(l + d)}`,
      `M${num(r - d)} ${num(t)} H${num(r)} V${num(t + d)}`,
      `M${num(r)} ${num(b - d)} V${num(b)} H${num(r - d)}`,
      `M${num(l + d)} ${num(b)} H${num(l)} V${num(b - d)}`
    ];
  }
  function center(el) {
    if (!(el instanceof Element)) return null;
    const r = rectFor(el);
    return r.width > .5 && r.height > .5 ? centerOf(r) : null;
  }
  function currentNav() {
    return center($('nav button[aria-current="page"]')) || center($('nav button')) || point(innerWidth / 2, innerHeight * .1);
  }
  function fallback(kind, trigger) {
    const i = trail.intent, age = i ? performance.now() - i.time : Infinity;
    if (i && age < 6000) { trail.intent = null; return point(i.x, i.y); }
    trail.intent = null;
    if (kind === 'menu') return center(trigger) || center(menu) || point(innerWidth * .7, innerHeight * .1);
    return currentNav();
  }

  function animate(kind, rect, origin, opts = {}) {
    stop();
    const D = kind==='panel'?BASE:BASE / Math.max(.01, s.speed);
    const original = opts.original || null;
    const stage = document.createElement('div');
      stage.id = 'inkMotionStage';
      stage.className = 'ink-plate ' + (kind === 'page' ? 'ink-behind' : '');
    if(original&&plane?.orbit)stage.style.setProperty('--accent',getComputedStyle(original).stroke);
    stage.setAttribute('aria-hidden', 'true');
    const svg = el('svg', { id: 'inkMotionSvg', class: 'ink-layer', viewBox: `0 0 ${innerWidth} ${innerHeight}`, width: innerWidth, height: innerHeight, focusable: 'false' });
    stage.appendChild(svg);
    // Create and mount the complete overlay in the hook call, never after a timer.
    let route = null, routeLen = 0, originalLen = 0, entry;
    if (original) {
      originalLen = original.getTotalLength();
      entry = original.getPointAtLength(originalLen);
      original.style.strokeDashoffset = '1';
      layer.classList.remove('ink-arrived');
      layer.classList.add('ink-moving');
    } else {
      entry = boundary(origin, rect);
      const d = polylineD(leader(origin, entry));
      route = path(d, 'ink-route');
      routeLen = route.getTotalLength();
    }
    const [framePts, opposite] = frameTrace(rect, entry), d = polylineD(framePts);
    const echo = path(polylineD(opposite), 'ink-echo');
    svg.appendChild(echo);
    if (route) svg.appendChild(route);
    const primary = path(d, 'ink-edge');
    svg.appendChild(primary);
    const frameLen = primary.getTotalLength();
    const regs = cornerMarks(rect).map(mark => {
      const n = path(mark, 'ink-reg');
      n.style.opacity = '0';
      svg.appendChild(n);
      return n;
    });
    const ring = el('circle', { class: 'ink-ring', cx: num(origin.x), cy: num(origin.y), r: .3 });
    const dot = el('circle', { class: 'ink-dot', cx: num(origin.x), cy: num(origin.y), r: .2 });
    ring.style.opacity = '0'; dot.style.opacity = '0';
    svg.append(ring, dot);
    const pen = el('g', { class: 'ink-pen', transform: `translate(${num(origin.x)} ${num(origin.y)})` });
    pen.append(el('circle', { class: 'ink-tip-halo', r: 4.6 }), el('circle', { class: 'ink-tip', r: 1.75 }));
    pen.style.opacity = '0';
    svg.appendChild(pen);
    surface.appendChild(stage);

    const reveals = [], classes = [];
    const reveal = (target, cls) => {
      if (!(target instanceof Element)) return;
      target.classList.remove('arrive', 'unfold', 'sweep');
      target.classList.add(cls);
      reveals.push(target); classes.push(cls);
    };
    if (kind === 'panel') { reveal(sheet, 'ink-arriving'); layer.classList.add('ink-focused'); }
    if (kind === 'menu') reveal(menu, 'ink-arriving');
    if (kind === 'page') { reveal($('#view'), 'ink-view'); reveal($('#title'), 'ink-heading'); if (mobile()) reveal(app, 'ink-survey'); }

    const a = { kind, D, start: performance.now(), raf: 0, stage, original, originalLen, route, routeLen, frameLen, primary, echo, regs, ring, dot, pen, reveals, classes, speed: s.speed };
    trail.active = a;
    draw(a, 0);
    a.raf = requestAnimationFrame(tick);
  }

  function draw(a, t) {
    const fade = 1 - smooth((t - T.fadeA) / (T.fadeB - T.fadeA));
    a.stage.style.opacity = String(fade);
    const appear = easeOut(clamp01(t / T.dot)), open = easeOut(clamp01(t / T.ring));
    a.dot.setAttribute('r', num(2.35 * appear));
    a.dot.style.opacity = String(clamp01(t / .04));
    a.ring.setAttribute('r', num(2.2 + 6.3 * open));
    a.ring.style.opacity = String(.96 * clamp01(t / .045));
    const routeP = smooth((t - T.routeA) / (T.routeB - T.routeA));
    if (a.original) {
      a.original.style.strokeDashoffset = String(1 - routeP);
      if (routeP >= .999) layer.classList.add('ink-arrived');
    } else if (a.route) a.route.style.strokeDashoffset = String(1 - routeP);
    const frameP = smooth((t - T.frameA) / (T.frameB - T.frameA));
    a.primary.style.strokeDashoffset = String(1 - frameP);
    const echoP = smooth((t - T.frameA - .018) / (T.echoB - T.frameA - .018));
    a.echo.style.strokeDashoffset = String(1 - echoP);
    a.regs.forEach((mark, i) => {
      const q = easeOut(clamp01((t - T.frameA - .018 - i * .031) / .095));
      mark.style.strokeDashoffset = String(1 - q);
      mark.style.opacity = q > 0 ? '.92' : '0';
    });
    if (t < T.routeA) return;
    let p, penOpacity = clamp01((t - T.routeA) / .028);
    if (t < T.frameA && a.route) {
      p = a.route.getPointAtLength(routeP * a.routeLen);
    } else if (t < T.frameA && a.original) {
      p = a.original.getPointAtLength(routeP * a.originalLen);
    } else {
      p = a.primary.getPointAtLength(frameP * a.frameLen);
      if (t > T.frameB) penOpacity *= 1 - .45 * clamp01((t - T.frameB) / (T.fadeA - T.frameB));
    }
    a.pen.setAttribute('transform', `translate(${num(p.x)} ${num(p.y)})`);
    a.pen.style.opacity = String(penOpacity);
  }
  function tick() {
    const a = trail.active;
    if (!a) return;
    if (motionOff(a.kind) || s.speed !== a.speed) { stop(a); return; }
    if ((a.kind === 'panel' && (layer.hidden || !sheet.isConnected)) || (a.kind === 'menu' && (menu.hidden || !menu.isConnected))) { stop(a); return; }
    const elapsed = performance.now() - a.start;
    const t = clamp01(elapsed / a.D);
    draw(a, t);
    if (t >= 1) stop(a);
    else a.raf = requestAnimationFrame(tick);
  }
  function stop(which) {
    const a = trail.active;
    if (!a || (which && which !== a)) return;
    trail.active = null;
    cancelAnimationFrame(a.raf);
    a.reveals.forEach((target, i) => target.classList.remove(a.classes[i]));
    layer.classList.remove('ink-focused');
    if (a.original) a.original.style.removeProperty('stroke-dashoffset');
    layer.classList.remove('ink-moving', 'ink-arrived');
    if (a.stage?.parentNode) a.stage.parentNode.removeChild(a.stage);
  }

  function panel() {
    if (motionOff('panel') || !s.panel || layer.hidden) { stop(); trail.intent = null; return; }
    const i = trail.intent, fresh = i && performance.now() - i.time < 6000;
    if (trail.skipRefresh || (fresh && skipAction(i.action))) { trail.skipRefresh = false; trail.intent = null; stop(); return; }
    trail.skipRefresh = false;
    const origin = fallback('panel');
    const rect = rectFor(sheet);
    if (rect.width < 4 || rect.height < 4) return;
    const op = $('#connector path');
    const original = op && getComputedStyle($('#connector')).display !== 'none' && op.getTotalLength() > 0 ? op : null;
    animate('panel', rect, original ? original.getPointAtLength(0) : origin, { original });
  }
  function menuHook(trigger) {
    if (motionOff() || menu.hidden) { stop(); trail.intent = null; trail.skipRefresh = false; return; }
    const i = trail.intent, fresh = i && performance.now() - i.time < 6000;
    if (trail.skipRefresh || (fresh && skipAction(i.action))) { trail.skipRefresh = false; trail.intent = null; stop(); return; }
    trail.skipRefresh = false;
    const rect = rectFor(menu);
    if (rect.width < 4 || rect.height < 4) return;
    const origin = fallback('menu', trigger);
    animate('menu', rect, origin);
  }
  function pageHook() {
    if (motionOff()) { stop(); trail.intent = null; return; }
    const origin = fallback('page');
    const mr = rectFor($('main'));
    const inset = Math.max(5, Math.min(14, Math.min(mr.width, mr.height) * .018));
    const rect = { left: mr.left + inset, top: mr.top + inset, right: mr.right - inset, bottom: mr.bottom - inset, width: Math.max(1, mr.width - inset * 2), height: Math.max(1, mr.height - inset * 2) };
    animate('page', rect, origin);
  }
  return {
    panel,
    menu: menuHook,
    page: pageHook,
    cancel() { stop(); trail.intent = null; trail.skipRefresh = false; },
    state() { const a = trail.active; return a ? { kind: a.kind, duration: a.D, start: a.start, speed: a.speed, overlayId: a.stage.id, svgId: a.stage.firstChild.id } : null; }
  };
})();

// Classic 3.9 · shared geometry; resolve paper once per opening, never in the frame loop.
const panelTiles = (() => {
  'use strict';
  const DURATION = 640, PAD = 256;
  const clamp01 = u => Math.min(1, Math.max(0, u));
  const ease = (a, b, u) => { const f = clamp01((u - a) / (b - a)); return f * f * (3 - 2 * f); };

  // These five blocks exactly match the original archive/search preview.
  const classicBlocks = '.shHead>*,.field,#matchInfo,#rows>.entry,.shFoot';
  // Other panel types (detail, console, note…) are grouped into whole text bands or controls,
  // never into inline fragments. A single opacity per block avoids multiplying opacity in nests.
  const atomicTags = new Set([
    'A', 'BUTTON', 'INPUT', 'TEXTAREA', 'SELECT', 'SUMMARY',
    'IMG', 'SVG', 'CANVAS', 'VIDEO', 'AUDIO', 'IFRAME', 'OBJECT', 'EMBED', 'PROGRESS', 'METER'
  ]);
  const atomicRoles = 'a[href],[role="button"],[role="link"],[role="tab"],[role="slider"],[role="checkbox"],[role="radio"],[role="switch"],[role="textbox"],[role="combobox"],[role="menuitem"],[role="option"]';
  let state = null;

  function restoreStyle(saved) {
    if (saved.attr === null) saved.el.removeAttribute('style');
    else saved.el.setAttribute('style', saved.attr);
  }
  function hasOwnText(el) {
    for (const node of el.childNodes) {
      if (node.nodeType === 3 && /\S/.test(node.nodeValue)) return true;
    }
    return false;
  }
  function isAtomic(el) {
    const tag = el.tagName.toUpperCase();
    if (atomicTags.has(tag) || el.isContentEditable) return true;
    return el.matches(atomicRoles);
  }

  function prepare() {
    const r = rectFor(sheet), w = r.width, h = r.height, viewH = innerHeight;
    // Calling before layout is a no-op; draw() can be retried once the dialog is displayed.
    if (!(w > 0 && h > 0 && viewH > 0)) return null;
    const palette = classicPapers[s.theme], mirror = sheet.classList.contains('left');
    const rows = Math.max(1, Math.round(h / 20)), cols = Math.max(1, Math.round(w / 20));
    const rand = random(18310);
    const x = i => Math.round(w * i / cols), y = j => Math.round(h * j / rows);
    const grid = [], pieces = [];
    for (let j = 0; j < rows; j++) {
      const row = [];
      grid.push(row);
      for (let i = 0; i < cols; i++) {
        const u = 1 - (i + .5) / cols, v = (j + .5) / rows;
        // Diagonal arrival front with small correlated variations along its edge.
        const m = .46 * u + .54 * v;
        const contour = 13 * Math.sin(11 * v + 2 * u) + 8 * Math.sin(17 * u + 9 * v) + 5 * Math.sin(39 * v - 3 * u);
        const lock = Math.min(562, Math.max(104, 118 + 424 * m + contour + (rand() + rand() - 1) * 39));
        const cell = { x: x(i), y: y(j), w: x(i + 1) - x(i), h: y(j + 1) - y(j), lock };
        row.push(cell);
        pieces.push(cell);
        const far = rand() < .22;
        cell.flight = far ? 100 + rand() * 72 : 22 + rand() * 23;
        cell.dx = far ? -64 - rand() * 175 : -(5 + rand() * 26);
        cell.dy = far ? (rand() - .32) * 168 : (rand() - .33) * 35;
        cell.sway = (rand() - .5) * (far ? 27 : 4);
        cell.far = far;
        cell.size = .12 + .36 * rand();
        cell.color = rand();
        cell.alpha = .67 + .33 * rand();
        cell.fine = rand() < .16;
        cell.seed = rand();
      }
    }

    // Reveal each real text band only once all tiles under its bounding box have arrived.
    // Only opacity is animated; text, focus, buttons and the DOM tree are untouched.
    const text = [];
    function track(el) {
      const b = rectFor(el);
      if (b.width <= 0 || b.height <= 0 || b.top > r.bottom || b.bottom < r.top) return;
      const left = mirror ? r.right-b.right : b.left-r.left, right = left + b.width;
      let ready = 0;
      for (const p of pieces) {
        if (p.y < b.bottom - r.top && p.y + p.h > b.top - r.top && p.x + p.w > left && p.x < right) {
          if (p.lock > ready) ready = p.lock;
        }
      }
      text.push({ el, ready, painted: null });
    }
    function collect(el) {
      if (el.matches(classicBlocks) || isAtomic(el) || hasOwnText(el)) track(el);
      else for (const child of el.children) collect(child);
    }
    for (const child of sheet.children) collect(child);

    const canvas = document.createElement('canvas');
    canvas.id = 'panelTilesFx';
    canvas.dataset.paper = s.theme;
    canvas.setAttribute('aria-hidden', 'true');
    const logicalW = w + PAD + 40;
    // Work in CSS-pixel geometry at up to 2x backing resolution. No DOM layout is read per frame.
    const ratio = Math.max(1, Math.min(2, Number(window.devicePixelRatio) || 1));
    canvas.width = Math.max(1, Math.ceil(logicalW * ratio));
    canvas.height = Math.max(1, Math.ceil(viewH * ratio));
    Object.assign(canvas.style, {
      position: 'fixed', left: (r.left - (mirror ? 40 : PAD)) + 'px', top: '0px',
      width: logicalW + 'px', height: viewH + 'px', zIndex: '18', pointerEvents: 'none'
    });
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    // Save the complete inline style attribute, not just our properties, so reset() is exact.
    // This preserves existing inline rules (and their absence) on sheet, layer and every text block.
    const styled = [{ el: sheet, attr: sheet.getAttribute('style') }, { el: layer, attr: layer.getAttribute('style') }];
    for (const a of text) styled.push({ el: a.el, attr: a.el.getAttribute('style') });
    const top = r.top;
    surface.append(canvas);
    return { sheet, layer, canvas, ctx, grid, cols, rows, w, h, pieces, text, styled, ratio, top,
      mirror, palette };
  }

  function reset() {
    const s = state;
    if (!s) return;
    state = null;
    for (const saved of s.styled) restoreStyle(saved);
    s.canvas.remove();
  }

  function guide(c, w, h, ms, palette) {
    const alpha = ease(0, 108, ms) * (1 - ease(452, 613, ms));
    if (alpha < .001) return;
    c.save();
    c.lineWidth = 1;
    c.strokeStyle = c.fillStyle = palette.accent;
    for (const [x, y, sx, sy] of [[0, 0, 1, 1], [w, 0, -1, 1], [w, h, -1, -1], [0, h, 1, -1]]) {
      const l = 11 + 10 * ease(0, 180, ms);
      c.globalAlpha = .7 * alpha;
      c.beginPath();
      c.moveTo(x + .5 + sx * l, y + .5);
      c.lineTo(x + .5, y + .5);
      c.lineTo(x + .5, y + .5 + sy * l);
      c.stroke();
      c.fillRect(x - 1, y - 1, 3, 3);
    }
    c.globalAlpha = .39 * alpha;
    c.beginPath();
    c.moveTo(w + .5, .5);
    c.lineTo(w + .5 - w * ease(12, 343, ms), .5);
    c.moveTo(w + .5, .5);
    c.lineTo(w + .5, h * ease(12, 460, ms) + .5);
    c.stroke();
    c.restore();
  }

  function tile(c, p, ms, palette) {
    const dt = p.lock - ms, f = clamp01(dt / p.flight);
    if (dt > p.flight || dt < -48) return false;
    const k = p.color, v = ease(0, 62, ms) * (1 - ease(.68, 1, f)) * p.alpha;
    if (v < .005) return false;
    const dx = p.dx * f * f, dy = p.dy * f * f + p.sway * Math.sin(Math.PI * f);
    const s = Math.max(2, Math.round((Math.min(p.w, p.h) - .7) * (1 - (1 - p.size) * Math.pow(f, .55))));
    const x = Math.round(p.x + (p.w - s) * .5 + dx), y = Math.round(p.y + (p.h - s) * .5 + dy);
    const shade = 1 - ease(0, 43, -dt), heavy = k < .069, solid = k < .41 || k > .65;
    c.globalAlpha = v * shade * (heavy ? .89 : .94);
    c.fillStyle = heavy ? palette.accent : k < .18 ? palette.mid : k < .28 ? palette.light : k < .41 ? palette.pale : k < .84 ? palette.paper : palette.fleck;
    if (solid) c.fillRect(x, y, s, s);
    c.globalAlpha = shade * v * (k < .41 ? .30 : k < .65 ? .80 : .40);
    c.strokeStyle = k < .59 ? palette.accent : palette.rule;
    c.lineWidth = 1;
    c.strokeRect(x + .5, y + .5, s - 1, s - 1);
    if (p.far && p.fine && dt > 12) {
      const z = Math.max(2, Math.round(s * .36));
      c.globalAlpha = .64 * v;
      c.fillStyle = palette.accent;
      c.fillRect(x - 9 - Math.round(19 * p.seed), y + Math.round(p.seed * 25), z, z);
    }
    return dt > 0;
  }

  function draw(ms) {
    ms = Number(ms);
    // Completion clears everything immediately; an invalid clock also degrades to the intact panel.
    if (!Number.isFinite(ms) || ms >= DURATION) { reset(); return { coverage: 1, moving: 0 }; }
    if (!state) { state = prepare(); if (!state) return { coverage: 1, moving: 0 }; }
    const { ctx: c, canvas, w, h, cols, grid, text, pieces, ratio, top } = state;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, canvas.width, canvas.height);
    const {mirror, palette}=state;
    c.setTransform(mirror ? -ratio : ratio, 0, 0, ratio, ratio * (mirror?w+40:PAD), ratio * top);
    const opacity=ease(0,268,ms);
    state.layer.style.setProperty('--wash',String(opacity));
    const paths = [];
    let fixed = 0, moving = 0;
    for (const row of grid) {
      let left = -1;
      for (let i = 0; i <= cols; i++) {
        const ready = i < cols && row[i].lock <= ms;
        if (ready) {
          fixed++;
          if (left < 0) left = row[i].x;
        } else if (left >= 0) {
          const p = row[i - 1], right = p.x + p.w;
          const l=mirror?Math.round(w)-right:left, r=mirror?Math.round(w)-left:right;
          paths.push(`M${l} ${p.y}H${r}V${p.y + p.h}H${l}Z`);
          left = -1;
        }
      }
    }
    state.sheet.style.clipPath = fixed===pieces.length?'inset(0)':paths.length ? `path("${paths.join('')}")` : 'inset(100%)';
    for (const a of text) {
      const value = String(ease(a.ready, a.ready + 58, ms));
      if (value !== a.painted) { a.el.style.opacity = value; a.painted = value; }
    }
    for (const p of pieces) if (tile(c, p, ms, palette)) moving++;
    guide(c, w, h, ms, palette);
    return { coverage: +(fixed / pieces.length).toFixed(3), moving };
  }
  return { draw, reset };
})();

  restore()
  const brand=$('.brand'),identity=mcText(desktop?'atlasDesktop':'atlasQQ')+' · '+snapshot.name
  brand.querySelector('b').textContent=mcText('atlasTitle')
  if(dual){
    brand.dataset.a='switchIdentity';brand.classList.add('switchable')
    const badge=brand.querySelector('small'),label=document.createElement('span'),swap=document.createElement('i')
    label.textContent=identity;swap.textContent='⇄';swap.setAttribute('aria-hidden','true')
    badge.replaceChildren(label,swap)
    brand.title=identity+' · '+mcText(desktop?'atlasToQQ':'atlasToDesktop')
    brand.setAttribute('aria-label',mcText('atlasTitle')+' · '+brand.title)
  }
  const ro=new ResizeObserver(()=>{
    const w=surface.clientWidth,h=surface.clientHeight
    if(!w||!h||(w===innerWidth&&h===innerHeight))return
    innerWidth=w;innerHeight=h;panelEntrance.stop();inkMotion.cancel();reflow()
  })
  ro.observe(surface);signal.addEventListener('abort',()=>ro.disconnect(),{once:true})
  paper();appearance();initBars();render()
  acceptEvents(snapshot.events,false)
  if(review){
    updateFailureCount(review.result.stats.total)
    if(review.fromConsole)s.stack.push({type:'console',title:'控制台',tab:0})
    openPanel({type:'failures',title:mcText('failTitle'),filter:'all',query:'',offset:0,result:review.result})
    s.returnFocus=$(review.fromConsole?'[data-a="console"]':'.mb-review-node')||brand
  }else if(route.serial){brand.focus({preventScroll:true});toast(route.refresh?mcText('atlasRefreshOK'):identity)}
  else if(!records.length)toast(mcText('atlasEmpty'))
  let offline=false
  return {
    save,expireReview,
    get snapshot(){return snapshot},
    get legacyNoStamp(){return atlasStampState(snapshot)==='legacy'},
    stop(){clearTimeout(toastTimer);panelEntrance.stop();inkMotion.cancel();ro.disconnect();plane=null},
    update(next){
      if(!matchesAtlasSnapshot(snapshot,next)||next.mode!==snapshot.mode||next.name!==snapshot.name){if(!expireReview())go('invalidated');return}
      offline=false;acceptEvents(next.events,true)
    },
    offline(){if(!offline)toast(mcText('atlasNoSignal'));offline=true}
  }
}

    // ---------- 插件入口 ----------
    function apply(ctx) {
      ctx.effect(function () {
        var face = ctx.locale
        var off = ['zh', 'en'].map(function (lang, index) {
          var dict = Object.fromEntries(Object.entries(MC_WORDS).map(function (pair) { return [pair[0], pair[1][index]] }))
          return face.register('memory-brain.core', lang, dict)
        })
        mcLocale = face
        mcTranslate = face.bind('memory-brain.core')
        return function () { mcLocale = null; mcTranslate = null; off.forEach(function (dispose) { dispose() }) }
      }, 'memory-brain: console locale')
      ctx.effect(function () {
        var style = document.createElement('style')
        style.setAttribute('data-memory-brain', '1')
        style.textContent = CSS + '\n' + ATLAS_CSS + '\n' + CORE_CSS + '\n' + NAV_CSS + '\n' + CLASSIC_CSS
        document.head.appendChild(style)
        return function () { style.remove() }
      }, 'memory-brain: styles')

      ctx.slots.inject('main', function () {
        return ctx.slots.inject('sidebar.panellist', function () {
          var offMain = ctx.slots.register({ name: 'main', key: PANEL_ID }, SurveyPanel)
          var offNav = ctx.slots.register({
            name: 'sidebar.panellist',
            id: PANEL_ID,
            order: 32,
            label: function () { return mcText('atlasTitle') },
          }, SidebarIcon)
          return function () { offMain() ; offNav() }
        })
      })
    }

    if (typeof window !== 'undefined') {
      window.__MB_DEBUG__ = {
        build: BUILD,
        project: project,
        makeView: makeView,
        layoutScene: layoutScene,
        zoomFor: zoomFor,
        phaseOf: phaseOf,
        omegaOf: omegaOf,
        mapRadius: mapRadius,
        orbitOf: orbitOf,
        ringOf: ringOf,
        promisePoint: promisePoint,
        promiseOrbit: promiseOrbit,
      }
    }

    return { name: 'memory-brain-atlas-019-r3', inject: ['slots', 'locale'], apply: apply }
  },
})
