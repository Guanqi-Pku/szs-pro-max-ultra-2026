const modeKeys = Object.keys(modeLabels)
const rankings = Object.fromEntries(modeKeys.map(key => [key, [...data.matched.modes[key].heroes]
  .sort((a, b) => b.liftPp - a.liftPp || a.hero - b.hero)
  .map((row, index) => ({ ...row, rank: index + 1 }))]))
const ranksByHero = Object.fromEntries(modeKeys.map(key => [key, new Map(rankings[key].map(row => [row.hero, row]))]))
const pairKey = (hero, other) => hero * characters.length + other
const pairsByMode = Object.fromEntries(modeKeys.map(key => [key, Object.fromEntries(['opponent', 'ally'].map(type => [
  type, new Map(data.matched.modes[key].pairs[type].map(row => [pairKey(row.hero, row.other), row])),
]))]))
const pairLimit = Math.max(10, ...modeKeys.map(key => Math.ceil(Math.max(0, ...Object.values(data.matched.modes[key].pairs)
  .flatMap(rows => rows.map(row => Math.abs(row.shrunkPp)))) / 10) * 10))
const matchAxes = {
  dealtPerGame: '场均伤害', takenPerGame: '场均承伤', killsPerGame: '场均击杀',
  dealtPerTurn: '每自身回合伤害', takenPerTurn: '每自身回合承伤', winRate: '胜率（%）',
}
let scatterAxis = 'dealtPerGame'
let rankHero = rankings[mode][0].hero
const plotLayouts = new Map()
const plotObserver = new ResizeObserver(() => redrawPlots())

function stage(id, label, matrix = false) {
  return '<div class="plot-stage'+(matrix?' matrix':'')+'"><canvas id="'+id+'" role="img" aria-label="'+label+'"></canvas>'+
    '<div class="plot-tip" hidden aria-hidden="true"></div></div>'
}

function renderScatter(draft = false) {
  const title = draft ? '角色出场率与胜率表现' : '角色强度与对局表现'
  return '<section class="panel"><div class="head"><h2>'+title+'</h2>'+
    (draft?'':field('横轴','scatterAxis',matchAxes,scatterAxis))+'</div>'+
    stage('scatterPlot', title)+
    '<div class="plot-key muted"><span><i></i>S 势力</span><span><i class="t"></i>T 势力</span><span>虚线表示全池基准</span></div>'+
    '<p class="muted plot-label plot-note" id="scatterReadout" aria-live="polite"></p></section>'
}

function renderRankPlot() {
  return '<section class="panel"><div class="head"><h2>三模式强度排名</h2>'+field('高亮角色','rankHero',heroOptions(),rankHero)+'</div>'+
    stage('rankPlot','三模式名次变化图，纵轴第一名在最上方')+
    '<p class="muted">每条线代表一名角色，按各模式的校正胜率差排名。</p>'+
    '<div class="rank-readout" id="rankReadout" aria-live="polite"></div>'+
    '<button class="name-button" id="rankRelations" data-hero="'+rankHero+'">查看此角色的克制与搭配</button></section>'
}

function pairButton(hero) {
  return '<button class="name-button" data-peer="'+hero+'" title="'+nm(hero)+'">'+nm(hero)+'</button>'
}

function renderMatrix() {
  const companion = kind === 'ally' ? '队友' : '对手'
  return '<section class="panel"><div class="head"><h2>'+companion+'关系热力图</h2></div>'+
    '<p class="muted plot-note">两轴按当前模式的强度名次排列。读取纵轴角色的结果，点击格子查看该配对。</p>'+
    stage('matrixPlot',companion+'关系矩阵，纵轴为观察角色，横轴为'+companion,true)+
    '<div class="heat-key"><span>−'+pairLimit+' pp</span><i aria-hidden="true"></i><span>+'+pairLimit+' pp</span></div>'+
    '<p class="muted plot-note">绿色高于阵容预期，红色低于预期，灰格表示低于最少局数或角色重复。</p></section>'
}

function pairBar(label, row) {
  const value = row?.shrunkPp
  const width = value == null ? 0 : 50 * Math.abs(value) / pairLimit
  const detail = row ? integer(row.n)+' 局 · 实际 '+pct(row.winRate)+' · 基准 '+pct(row.expectedRate) : '当前筛选下无数据'
  return '<div class="pair-line" title="'+detail+'">'+label+
    '<span class="bar" aria-hidden="true"><i class="'+(value<0?'neg':'')+'" style="left:'+(value<0?50-width:50)+'%;width:'+width+'%"></i></span>'+
    '<b class="'+tone(value)+'">'+sign(value)+'</b></div>'
}

function renderPairPlot(all) {
  const title = kind === 'ally' ? '队友搭配' : '对手克制'
  if (peer !== 'all') {
    const key = pairKey(focus,Number(peer))
    const bars = modeKeys.map(keyMode => {
      const row = pairsByMode[keyMode][kind].get(key)
      let stats = '此模式无该配对'
      if (row) stats = row.n<cutoff ? integer(row.n)+' 局，低于当前门槛' : integer(row.n)+' 局 · 实际 '+pct(row.winRate)+' · 阵容预期 '+pct(row.expectedRate)
      return '<div class="pair-mode'+(keyMode===mode?' active':'')+'">'+pairBar('<span>'+modeLabels[keyMode]+'</span>',row?.n>=cutoff?row:null)+
        '<small class="muted">'+stats+'</small></div>'
    }).join('')
    return '<section class="panel"><div class="head"><h2>同一配对的跨模式表现</h2>'+
      '<button class="control-button" id="swapPair">互换观察方向</button></div>'+
      '<h3>'+nm(focus)+' → '+nm(Number(peer))+'</h3><p class="muted plot-note">'+title+' · 收缩后的胜率差（百分点）</p>'+
      '<div class="pair-bars pair-modes">'+bars+'</div></section>'
  }
  const rows = all.filter(row => row.n >= cutoff).sort((a,b) => b.shrunkPp-a.shrunkPp)
  const above = rows.filter(row => row.shrunkPp>0).slice(0,5)
  const below = rows.filter(row => row.shrunkPp<0).slice(-5).reverse()
  return '<section class="panel"><div class="head"><h2>'+nm(focus)+'的'+title+'排行</h2></div>'+
    '<p class="muted">各取正负差最大的五组。点击配对角色比较三个模式。</p>'+
    '<div class="pair-bars">'+[...above,...below].map(row => pairBar(pairButton(row.other),row)).join('')+'</div>'+
    (above.length||below.length?'':'<p class="empty">当前最少局数下无可绘制的差值。</p>')+
    '<p class="muted plot-note">相对阵容预期的收缩胜率差（百分点）</p></section>'
}

function canvasFrame(canvas) {
  const { width, height } = canvas.getBoundingClientRect()
  const scale = Math.min(window.devicePixelRatio || 1, 2)
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round(height * scale)
  const ctx = canvas.getContext('2d')
  ctx.scale(scale, scale)
  ctx.font = '11px system-ui, sans-serif'
  return { ctx, width, height }
}

function plotLine(ctx, x1, y1, x2, y2, color, dashed = false) {
  ctx.strokeStyle = color
  ctx.setLineDash(dashed?[4,3]:[])
  ctx.beginPath()
  ctx.moveTo(x1,y1)
  ctx.lineTo(x2,y2)
  ctx.stroke()
  ctx.setLineDash([])
}

function plotText(ctx, label, x, y, align = 'left') {
  ctx.fillStyle = '#4d655c'
  ctx.textAlign = align
  ctx.fillText(label,x,y)
}

function plotDot(ctx, x, y, radius, color, ring) {
  ctx.beginPath()
  ctx.arc(x,y,radius,0,2*Math.PI)
  ctx.fillStyle = color
  ctx.fill()
  if (ring) {
    ctx.strokeStyle = '#fffefb'
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(x,y,radius+2,0,2*Math.PI)
    ctx.strokeStyle = color
    ctx.stroke()
  }
}

function pointPicker(points, radius) {
  return (x,y) => {
    let nearest = null
    let distance = radius**2
    for (const point of points) {
      const next = (point.x-x)**2+(point.y-y)**2
      if (next<=distance) {
        nearest = point
        distance = next
      }
    }
    return nearest
  }
}

function scatterValue(row, axis) {
  return axis==='winRate'||axis==='appearanceRate' ? row[axis]*100 : row[axis]
}

function drawScatter(canvas) {
  const draft = view==='draft'
  const axis = draft?'appearanceRate':scatterAxis
  const label = draft?'每局出场率（%）':matchAxes[axis]
  const rows = draft?data.draft.modes[mode][tier].heroes:rankings[mode]
  const reference = modeKeys.flatMap(key => draft ? Object.values(data.draft.modes[key]).flatMap(cohort => cohort.heroes) : rankings[key])
  const maxX = Math.max(0.01,...reference.map(row => scatterValue(row,axis)))
  const unit = 10**Math.floor(Math.log10(maxX))/2
  const xLimit = Math.ceil(maxX/unit)*unit
  const yLimit = Math.max(10,Math.ceil(Math.max(...reference.map(row => Math.abs(row.liftPp)))/10)*10)
  const { ctx,width,height } = canvasFrame(canvas)
  const left = 37, right = width-17, top = 24, bottom = height-42
  const x = value => left+value/xLimit*(right-left)
  const y = value => top+(yLimit-value)/(2*yLimit)*(bottom-top)
  plotText(ctx,'校正胜率差（百分点）',left,13)
  for (const value of [-yLimit,-yLimit/2,0,yLimit/2,yLimit]) {
    plotLine(ctx,left,y(value),right,y(value),value===0?'#768b81':'#e1e9e1',value===0)
    plotText(ctx,String(value),left-6,y(value)+4,'right')
  }
  for (const step of [0,1,2,3,4]) {
    const value = step*xLimit/4
    plotLine(ctx,x(value),top,x(value),bottom,'#e1e9e1')
    plotText(ctx,Number(value.toPrecision(3)).toString(),x(value),bottom+16,'center')
  }
  plotText(ctx,label,(left+right)/2,height-7,'center')
  const visible = rows.filter(row => matches(row) && Number.isFinite(row[axis]) && Number.isFinite(row.liftPp))
  const describe = row => characters[row.hero].name+' · '+label+' '+decimal(scatterValue(row,axis))+' · '+sign(row.liftPp)+' pp'+(draft?'':' · 第 '+row.rank+' 名')
  const points = visible.map(row => ({ hero:row.hero,x:x(scatterValue(row,axis)),y:y(row.liftPp),label:describe(row) }))
  points.sort((a,b) => Number(a.hero===rankHero)-Number(b.hero===rankHero))
  for (const point of points) {
    const selected = point.hero===rankHero
    const color = characters[point.hero].nation==='S'?'#177768':'#ab503e'
    plotDot(ctx,point.x,point.y,selected?6:3.7,color,selected)
  }
  const selected = visible.find(row => row.hero===rankHero)
  byId('scatterReadout').textContent = selected ? describe(selected) : visible.length ? '悬停查看数据，点击高亮角色。' : '没有符合搜索条件的角色。'
  return pointPicker(points,14)
}

function drawRanks(canvas) {
  const { ctx,width,height } = canvasFrame(canvas)
  const x = index => 54+index*(width-104)/2
  const y = rank => 18+(rank-1)/(characters.length-1)*(height-55)
  const ticks = [1,20,40,60,characters.length]
  for (const rank of ticks) {
    plotLine(ctx,x(0),y(rank),x(2),y(rank),'#e1e9e1')
    plotText(ctx,String(rank),x(0)-10,y(rank)+4,'right')
  }
  modeKeys.forEach((key,index) => {
    plotLine(ctx,x(index),y(1),x(index),y(characters.length),'#dde6dc')
    plotText(ctx,modeLabels[key],x(index),height-9,'center')
  })
  const heroOrder = characters.map((_,hero) => hero).filter(hero => hero!==rankHero).concat(rankHero)
  const points = []
  for (const hero of heroOrder) {
    const selected = hero===rankHero
    const line = modeKeys.map((key,index) => {
      const row = ranksByHero[key].get(hero)
      const point = { hero,x:x(index),y:y(row.rank),label:characters[hero].name+' · '+modeLabels[key]+' 第 '+row.rank+' 名 · '+sign(row.liftPp)+' pp' }
      points.push(point)
      return point
    })
    ctx.lineWidth = selected?2.6:0.8
    const color = selected?'#157458':'#c6d6cb85'
    for (let i = 1; i < line.length; i++) plotLine(ctx,line[i-1].x,line[i-1].y,line[i].x,line[i].y,color)
    if (selected) for (const point of line) plotDot(ctx,point.x,point.y,4.3,color,false)
  }
  byId('rankReadout').innerHTML = modeKeys.map(key => {
    const row = ranksByHero[key].get(rankHero)
    return '<span>'+modeLabels[key]+' <b>#'+row.rank+'</b> '+sign(row.liftPp)+' pp</span>'
  }).join('')
  byId('rankHero').value = String(rankHero)
  byId('rankRelations').dataset.hero = rankHero
  return pointPicker(points,10)
}

function heatColor(value) {
  const neutral = [246,245,237]
  const edge = value>=0?[17,100,81]:[163,66,48]
  const amount = Math.sqrt(Math.abs(value)/pairLimit)
  return 'rgb('+neutral.map((base,index) => Math.round(base+amount*(edge[index]-base))).join(',')+')'
}

function drawMatrix(canvas) {
  const { ctx,width,height } = canvasFrame(canvas)
  const order = rankings[mode]
  const pairMap = pairsByMode[mode][kind]
  const pad = 34
  const cell = (Math.min(width,height)-pad-9)/order.length
  const end = pad+cell*order.length
  order.forEach(({hero},i) => order.forEach(({hero:other},j) => {
    const row = pairMap.get(pairKey(hero,other))
    ctx.fillStyle = row?.n>=cutoff?heatColor(row.shrunkPp):'#dce0d9'
    ctx.fillRect(Math.floor(pad+j*cell),Math.floor(pad+i*cell),Math.ceil(cell)+1,Math.ceil(cell)+1)
  }))
  plotText(ctx,kind==='ally'?'队友名次 →':'对手名次 →',pad,12)
  plotText(ctx,'本角',3,12)
  for (const rank of [1,20,40,60,order.length]) {
    const at = pad+(rank-0.5)*cell
    plotText(ctx,String(rank),at,28,'center')
    plotText(ctx,String(rank),pad-7,at+4,'right')
  }
  const indexA = ranksByHero[mode].get(focus).rank-1
  ctx.strokeStyle = '#174336'
  ctx.lineWidth = 1
  ctx.strokeRect(pad,pad+indexA*cell,end-pad,cell)
  if (peer!=='all') {
    const indexB = ranksByHero[mode].get(Number(peer)).rank-1
    ctx.lineWidth = 2
    ctx.strokeRect(pad+indexB*cell-1,pad+indexA*cell-1,cell+2,cell+2)
  }
  return (x,y) => {
    if (x<pad||x>=end||y<pad||y>=end) return null
    const hero = order[Math.floor((y-pad)/cell)].hero
    const other = order[Math.floor((x-pad)/cell)].hero
    const row = pairMap.get(pairKey(hero,other))
    const detail = row?.n>=cutoff ? sign(row.shrunkPp)+' pp · '+integer(row.n)+' 局 · 胜 '+pct(row.winRate) : '当前筛选下无数据'
    return { hero,other,pickable:row?.n>=cutoff,label:characters[hero].name+' → '+characters[other].name+' · '+detail }
  }
}

const plotDrawers = { scatterPlot:drawScatter, rankPlot:drawRanks, matrixPlot:drawMatrix }

function redrawPlots() {
  for (const [id,draw] of Object.entries(plotDrawers)) {
    const canvas = byId(id)
    if (canvas?.clientWidth) plotLayouts.set(id,draw(canvas))
  }
}

function selectPair(hero,other) {
  focus = hero
  peer = String(other)
  render()
}

function showPairExample(value) {
  const [key,type,heroId,otherId] = value.split(',')
  const hero = characters.findIndex(character => character.id===heroId)
  const other = characters.findIndex(character => character.id===otherId)
  if (hero<0||other<0) return
  mode = key
  kind = type
  selectPair(hero,other)
  byId('matrixPlot').parentElement.parentElement.scrollIntoView({block:'start'})
}

function mountPlots() {
  plotObserver.disconnect()
  plotLayouts.clear()
  for (const id of Object.keys(plotDrawers)) {
    const canvas = byId(id)
    if (!canvas) continue
    const wrapper = canvas.parentElement
    const tip = wrapper.querySelector('.plot-tip')
    const hit = event => {
      const bounds = canvas.getBoundingClientRect()
      return plotLayouts.get(id)?.(event.clientX-bounds.left,event.clientY-bounds.top)
    }
    canvas.addEventListener('pointermove',event => {
      const point = hit(event)
      tip.hidden = !point
      if (!point) return
      const box = wrapper.getBoundingClientRect()
      tip.textContent = point.label
      const left = Math.max(4,Math.min(event.clientX-box.left+12,box.width-tip.offsetWidth-4))
      const top = Math.max(4,Math.min(event.clientY-box.top+13,box.height-tip.offsetHeight-4))
      tip.style.left = left+'px'
      tip.style.top = top+'px'
    })
    canvas.addEventListener('pointerleave',() => { tip.hidden = true })
    canvas.addEventListener('click',event => {
      const point = hit(event)
      if (!point) return
      if (id==='matrixPlot') {
        if (point.pickable) selectPair(point.hero,point.other)
      } else {
        rankHero = point.hero
        redrawPlots()
      }
    })
    plotObserver.observe(canvas)
  }
  redrawPlots()
}
