import {renderRide} from './ride-render.js';
import {verifyRide} from './ride-verify.js';

// 走带交付会话：保留上一件合格成品；新走带无解或核验失败时不覆盖旧制品，
// 仅回报冲突核验段与被钉住的控制点。立体声与折叠始终取自同一份走带渲染。
export function rideSession(){
  let artifact=null;
  return {
    get artifact(){ return artifact; },
    commit(source,spec,options={}){
      const rendered=renderRide(source,spec,options);
      if(!rendered.feasible){
        return {committed:false, kept:!!artifact,
          conflictSegments:rendered.conflictSegments, lockedPoints:rendered.lockedPoints,
          failedFrame:rendered.failedFrame, reason:rendered.reason, artifact};
      }
      const report=verifyRide(source,spec,rendered);
      if(!report.ok){
        return {committed:false, kept:!!artifact, violations:report.violations, artifact};
      }
      artifact=rendered;
      return {committed:true, artifact, report};
    },
  };
}
