import {solveRide} from '../audio/ride-solve.js';
import {renderRide} from '../audio/ride-render.js';
import {verifyRide} from '../audio/ride-verify.js';
import {rideSession} from '../audio/ride-session.js';
import {demoRideSpec} from '../audio/ride-demo.js';

const session=rideSession();

export function mountRide({source,status,onRendered}){
  const spec=demoRideSpec(source);
  const describe=(outcome)=>{
    const lines=[];
    if(outcome.conflictSegments?.length)
      lines.push(`冲突核验段 ${outcome.conflictSegments.map(s=>`帧${s.start}–${s.end}（差值上限 ${s.limit}）`).join('、')}`);
    if(outcome.lockedPoints?.length)
      lines.push(`锁定点 ${outcome.lockedPoints.map(l=>`路${l.channel+1}@帧${l.frame}`).join('、')}`);
    return `走带无解，保留${outcome.kept?'旧':'无'}制品：${lines.join('；')||outcome.reason}`;
  };
  const run=(override)=>{
    const outcome=session.commit(source,override??spec,{ceiling:-1,protect:true});
    if(!outcome.committed){ status.textContent=describe(outcome); return null; }
    const rendered=outcome.artifact;
    status.textContent=`走带已交付 · 总调节量 ${rendered.cost.toFixed(3)} · 总线增益 ${rendered.gain.toFixed(3)}`;
    onRendered(rendered);
    return rendered;
  };
  return {
    spec,
    solve:()=>solveRide(source,spec),
    run,
    // 收紧核验段：两路同刻叠加时无解，但把第一路静音（单听）即恢复可行。
    runStrict(){
      const tight=demoRideSpec(source,{limit:0.2});
      const both=session.commit(source,tight,{ceiling:-1,protect:true});
      if(both.committed){ run(); return; }
      const solo=structuredClone(tight); solo.channels[0].muted=true;
      const single=session.commit(source,solo,{ceiling:-1,protect:true});
      status.textContent=`叠加失败（${describe(both)}）；第一路静音单听 ${single.committed?'合格并已交付':'仍失败'}。`;
      if(single.committed) onRendered(single.artifact);
    },
    // 改稿：中段控制点钉成极端档，制造彻底无解，用于演示保留旧制品。
    pinExtreme(){
      const pinned=structuredClone(spec);
      pinned.channels.forEach(channel=>{
        if(channel.muted) return;
        const mid=channel.points[1];
        mid.options=[{gains:[0.9,0.1]}]; mid.pinned=true;
      });
      return run(pinned);
    },
    get artifact(){ return session.artifact; },
  };
}

export {verifyRide,renderRide};
