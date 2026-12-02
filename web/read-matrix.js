export function readMatrix(body){
  return [...body.rows].map(row=>{
    const input=name=>row.querySelector(`[name=${name}]`);
    return {channel:row.dataset.channel,gains:['left','right'].map(key=>input(key).valueAsNumber),
      delay:input('delay').valueAsNumber,muted:input('muted').checked};
  });
}
