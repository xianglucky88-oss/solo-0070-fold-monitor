import {rideCoefficients} from './ride-coeff.js';

const MAX_STATES=100000;

function fail(message){ throw Error(message); }

// 校验走带规格，并把每路控制点整理成统一时间轴。
export function validateRide(source,spec){
  if(!source || !Number.isInteger(source.frames) || source.frames<=0 || !Array.isArray(source.samples))
    fail('走带需要有效的多声道源录音。');
  if(!spec || !Array.isArray(spec.channels) || spec.channels.length!==source.samples.length)
    fail('走带路数必须与源录音声道数一致。');
  if(!Number.isFinite(spec.maxStep) || spec.maxStep<0) fail('每帧最大变化量需为非负数。');
  const segments=spec.segments??[];
  if(!Array.isArray(segments)) fail('交付核验段需为列表。');
  for(const seg of segments){
    if(!seg || !Number.isInteger(seg.start) || !Number.isInteger(seg.end) ||
       seg.start<0 || seg.end>=source.frames || seg.start>seg.end ||
       !Number.isFinite(seg.limit) || seg.limit<0)
      fail('核验段帧界或左右差值上限无效。');
  }
  let frames=null;
  const channels=spec.channels.map((channel,ci)=>{
    if(!channel || !Array.isArray(channel.points) || channel.points.length===0)
      fail(`第 ${ci+1} 路至少需要一个控制点。`);
    if(typeof channel.muted!=='boolean') fail(`第 ${ci+1} 路缺少静音标记。`);
    const points=[...channel.points].sort((a,b)=>a.frame-b.frame);
    const local=[];
    for(const point of points){
      if(!point || !Number.isInteger(point.frame) || point.frame<0 || point.frame>=source.frames)
        fail(`第 ${ci+1} 路控制点帧位无效。`);
      if(local.includes(point.frame)) fail(`第 ${ci+1} 路控制点帧位重复。`);
      local.push(point.frame);
      if(!Array.isArray(point.options) || point.options.length===0)
        fail(`第 ${ci+1} 路帧 ${point.frame} 的允许档位为空。`);
      for(const option of point.options){
        if(!option || !Array.isArray(option.gains) || option.gains.length!==2 ||
           option.gains.some(g=>!Number.isFinite(g)||Math.abs(g)>2))
          fail(`第 ${ci+1} 路帧 ${point.frame} 存在 ±2 之外的档位。`);
      }
      if(point.pinned && point.options.length!==1)
        fail(`第 ${ci+1} 路帧 ${point.frame} 钉住时只能保留一个档位。`);
      const suggested=point.suggested??0;
      if(!Number.isInteger(suggested) || suggested<0 || suggested>=point.options.length)
        fail(`第 ${ci+1} 路帧 ${point.frame} 的原建议档不存在。`);
    }
    if(frames===null) frames=local;
    else if(local.length!==frames.length || local.some((f,i)=>f!==frames[i]))
      fail('各路控制点必须位于同一组时间轴帧位。');
    return {muted:channel.muted,points};
  });
  return {frames,channels,segments,maxStep:spec.maxStep};
}

function enumerate(counts){
  const total=counts.reduce((a,b)=>a*b,1);
  if(total>MAX_STATES) fail('允许档位组合过多，无法在限额内求解。');
  const states=new Array(total);
  for(let s=0;s<total;s++){
    const digits=new Array(counts.length), x=s;
    for(let ch=counts.length-1,radix=1;ch>=0;ch--){ digits[ch]=Math.floor(x/radix)%counts[ch]; radix*=counts[ch]; }
    states[s]=digits;
  }
  return states;
}

// 某路在两个控制点之间逐帧的左右系数；区间外填 NaN，保证只在当前过渡区间内取值。
function channelRows(channel,pointA,optionA,pointB,optionB){
  const rows=rideCoefficients([
    {frame:pointA.frame,gains:pointA.options[optionA].gains},
    {frame:pointB.frame,gains:pointB.options[optionB].gains},
  ], pointB.frame+1);
  for(let f=0;f<=pointB.frame;f++) if(f<pointA.frame) rows[f]=[NaN,NaN];
  return rows;
}

// 端点之外沿用最近控制点的常系数表；区间外填 NaN。
function constantRows(option,length,from=0,to=length-1){
  const rows=new Array(length);
  for(let i=0;i<length;i++) rows[i]=(i>=from&&i<=to)?option.gains:[NaN,NaN];
  return rows;
}

// 核验区间内每一帧的左右差值上限；静音路不作贡献。
function segmentsHold(channels,digitsA,digitsB,provider,from,to,segments){
  for(const seg of segments){
    const lo=Math.max(seg.start,from), hi=Math.min(seg.end,to);
    if(lo>hi) continue;
    const per=channels.map((channel,ch)=>{
      if(channel.muted) return null;
      const table=provider(ch,digitsA[ch],digitsB[ch]);
      return table.map(row=>Number.isFinite(row[0])?row:null);
    });
    for(let f=lo;f<=hi;f++){
      let left=0,right=0;
      for(let ch=0;ch<channels.length;ch++){
        if(!per[ch] || !per[ch][f]) continue;
        const gains=per[ch][f];
        left+=gains[0]; right+=gains[1];
      }
      if(Math.abs(left-right)>seg.limit+1e-12) return false;
    }
  }
  return true;
}
function stepHold(channels,prev,next,span,maxStep){
  if(span===0) return true;
  for(let ch=0;ch<channels.length;ch++){
    if(channels[ch].muted) continue; // 静音路不作贡献，不受走带变化量约束
    const a=channels[ch].points[prev.k].options[prev.digits[ch]].gains;
    const b=channels[ch].points[next.k].options[next.digits[ch]].gains;
    // 线性插值下每帧变化量恒为总差/跨度，只需检查端点档位差。
    for(let c=0;c<2;c++) if(Math.abs(b[c]-a[c])/span>maxStep+1e-12) return false;
  }
  return true;
}

function lexCompare(a,b){
  for(let i=0;i<a.length;i++){ if(a[i]!==b[i]) return a[i]-b[i]; }
  return 0;
}

// 在允许的走带中选总调节量最小的一套；同分按输入档位次序定。
export function solveRide(source,spec){
  const {frames,channels,segments,maxStep}=validateRide(source,spec);
  const pointCount=frames.length;
  const states=frames.map((_,k)=>enumerate(channels.map(channel=>channel.points[k].options.length)));
  const pointCost=(k,digits)=>{
    let sum=0;
    channels.forEach((channel,ch)=>{
      if(channel.muted) return; // 静音路不作贡献，不产生调节量
      const point=channel.points[k], chosen=point.options[digits[ch]].gains;
      const suggested=point.options[point.suggested??0].gains;
      sum+=Math.abs(chosen[0]-suggested[0])+Math.abs(chosen[1]-suggested[1]);
    });
    return sum;
  };
  // dp[k][stateIndex] = {cost,parent,key}
  const dp=new Array(pointCount);
  const firstFrame=frames[0];
  dp[0]=states[0].map(digits=>{
    const ok=segmentsHold(channels,digits,digits,(ch,a)=>
      constantRows(channels[ch].points[0].options[a],firstFrame+1,0,firstFrame),0,firstFrame,segments);
    return ok?{cost:pointCost(0,digits),parent:-1,key:[...digits]}:null;
  });
  let failedAt=-1;
  for(let k=1;k<pointCount && failedAt<0;k++){
    dp[k]=new Array(states[k].length).fill(null);
    const span=frames[k]-frames[k-1];
    for(const [s,digits] of states[k].entries()){
      let best=null;
      for(const [p,prevDigits] of states[k-1].entries()){
        const prev=dp[k-1][p];
        if(!prev) continue;
        if(!stepHold(channels,{k:k-1,digits:prevDigits},{k,digits},span,maxStep)) continue;
        const ok=segmentsHold(channels,prevDigits,digits,(ch,a,b)=>
          channelRows(channels[ch],channels[ch].points[k-1],a,channels[ch].points[k],b),
          frames[k-1],frames[k],segments);
        if(!ok) continue;
        const candidate={cost:prev.cost+pointCost(k,digits),parent:p,key:[...prev.key,...digits]};
        if(!best || candidate.cost<best.cost ||
           (candidate.cost===best.cost && lexCompare(candidate.key,best.key)<0)) best=candidate;
      }
      // 单个目标状态无可行前驱时仅记为不可达，其余状态继续；整列全空才判定无解。
      if(best) dp[k][s]=best;
    }
    if(dp[k].every(entry=>!entry)) failedAt=k;
  }
  const last=pointCount-1, tailFrom=frames[last], tailTo=source.frames-1;
  let winner=null, winnerState=-1;
  if(failedAt<0){
    for(const [s,digits] of states[last].entries()){
      const entry=dp[last][s];
      if(!entry) continue;
      const ok=segmentsHold(channels,digits,digits,(ch,a)=>
        constantRows(channels[ch].points[last].options[a],tailTo+1,tailFrom,tailTo),tailFrom,tailTo,segments);
      if(!ok) continue;
      if(!winner || entry.cost<winner.cost ||
         (entry.cost===winner.cost && lexCompare(entry.key,winner.key)<0)){ winner=entry; winnerState=s; }
    }
    if(!winner) failedAt=last;
  }
  if(failedAt>=0 || !winner){
    const k=Math.max(failedAt,0);
    const locked=channels.map((channel,ch)=>({channel:ch,frame:frames[k],pinned:!!channel.points[k].pinned}))
      .filter(x=>x.pinned);
    const conflictSegments=segments.filter(seg=>{
      const from=k===0?0:frames[k-1], to=frames[k];
      const lo=Math.max(seg.start,from), hi=Math.min(seg.end,to);
      if(lo>hi) return false;
      const prevStates=k===0?[null]:states[k-1].filter((_,s)=>dp[k-1][s]);
      return !states[k].some(digits=>prevStates.some(prevDigits=>{
        if(prevDigits && !stepHold(channels,{k:k-1,digits:prevDigits},{k,digits},frames[k]-frames[k-1],maxStep)) return false;
        const provider=(ch,a,b)=>k===0
          ?constantRows(channels[ch].points[0].options[a],to+1,from,to)
          :channelRows(channels[ch],channels[ch].points[k-1],a,channels[ch].points[k],b);
        return segmentsHold(channels,prevDigits??digits,digits,provider,from,to,[seg]);
      }));
    }).map(seg=>({start:seg.start,end:seg.end,limit:seg.limit}));
    return {feasible:false,failedFrame:frames[k],conflictSegments,
      lockedPoints:locked,reason:`帧 ${frames[k]} 处没有满足全部约束的走带。`};
  }
  const path=new Array(pointCount);
  let s=winnerState;
  for(let k=last;k>=0;k--){ path[k]=states[k][s]; s=dp[k][s].parent; }
  const selection=channels.map((channel,ch)=>channel.points.map((point,k)=>({
    frame:point.frame, option:path[k][ch], pinned:!!point.pinned, gains:[...point.options[path[k][ch]].gains],
  })));
  return {feasible:true,cost:winner.cost,frames:[...frames],selection,key:winner.key};
}
