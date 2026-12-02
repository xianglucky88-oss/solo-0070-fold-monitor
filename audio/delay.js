export function compileRoutes(routes,rate){
  return routes.map((route,index)=>({...route,index,frames:Math.round(route.delay*rate/1000)}));
}
