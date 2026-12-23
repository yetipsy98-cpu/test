'use strict';
(function (CM) {
  const C = CM.City.prototype, L = CM.LU;
  const labels = new Map([[L.RES,'住宅'],[L.COM,'商业楼'],[L.IND,'厂房'],[L.MIX,'商住楼'],[L.PARK,'公园'],[L.HILL,'山地'],[L.WATER,'水域'],[L.RURAL,'空地']]);
  const projects = new Map([[L.RES,[18,360,0]],[L.COM,[24,0,220]],[L.IND,[28,0,180]],[L.MIX,[21,240,120]]]);
  const D=CM.DATA,U=CM.U,baseHeightFor=C.heightFor;
  C.heightFor = function(c,year) {
    const base=baseHeightFor.call(this,c,year);
    if(!this.emptySandbox) return base;
    const land=this.lu[c],people=this.pop[c],jobs=this.jobs[c];
    if(people+jobs<=0) return base;
    const era=year<1995?0:year<2005?1:2;
    let target=base,cap=400;
    if(land===L.RES){target=22+2.2*Math.sqrt(people);cap=[21,75,150][era];}
    else if(land===L.MIX){target=28+4.3*Math.sqrt(people+jobs);cap=[25,90,170][era];}
    else if(land===L.COM){target=30+5*Math.sqrt(jobs);cap=[48,180,380][era];}
    else if(land===L.IND){target=12+1.3*Math.sqrt(jobs);cap=26;}
    else return base;
    const region=this.regions[this.region[c]],mh=(region&&region.maxHeight)||D.maxHeight;
    if(mh) cap=Math.min(cap,U.interp(mh,year));
    const hills=this.hillLimits(),home=hills.homes[c],work=hills.jobs[c];
    const homeCap=home<1?10+30*home:Infinity;
    const hillCap=work<1&&(land===L.COM||land===L.MIX)?Math.min(homeCap,15+60*work):homeCap;
    cap=Math.min(cap,hillCap);
    const variation=.9+.2*U.hash2(c,7,this.seed);
    return Math.max(base,Math.min(cap,target)*variation);
  };
  const day = clock => Date.UTC(clock.y,clock.m-1,clock.d)/86400000;
  C.plotFrontage = function(c) {
    const x=c%this.W+.5, y=Math.floor(c/this.W)+.5;
    return this.sandboxRoads.some(r=>(r.level || 'surface')==='surface' && CM.U.distToSeg(x,y,...r.a,...r.b)<=1.6);
  };
  C.updatePlots = function(g,clock, tomorrow) {
    if (!this.emptySandbox) return;
    const sites=this.buildSites ||= {}, today=day(clock)+(tomorrow?1:0);
    let completed=0;
    for(let c=0;c<this.N;c++) if(this.pop[c]+this.jobs[c]>0) {
      const h=this.heightFor(c,clock.y);
      if(Math.abs(h-this.bh[c])>.25) {this.bh[c]=h;this.dirty.add(c);this.version++;}
    }
    if (!this.plotQueue) {
      this.plotQueue=new Set();
      for (let c=0;c<this.N;c++) if (this.planPreview[c] && !this.pop[c] && !this.jobs[c]) this.plotQueue.add(c);
    }
    for (const [key,job] of Object.entries(sites)) {
      const c=Number(key);
      if (this.plan[c]!==job.use || !this.plotFrontage(c)) {delete sites[c]; this.version++; continue;}
      if (job.end>today) continue;
      this.lu[c]=job.use; this.pop[c]+=job.people; this.jobs[c]+=job.jobs;
      this.street[c]=1; this.bh[c]=this.heightFor(c,clock.y); this.urbanYear[c]=clock.y;
      this.dirty.add(c); this.version++; completed++; delete sites[c]; this.plotQueue.delete(c);
    }
    if (!this.plotQueue.size) { this.syncCompletedPlots(g,completed); return completed; }
    const demand=this.planDemand(clock.y+(clock.m-1)/12);
    const available={people:Math.floor(demand.people),commercial:Math.floor(demand.commercial),industrial:Math.floor(demand.industrial)};
    for (const job of Object.values(sites)) {
      available.people-=job.people; available[job.use===L.IND?'industrial':'commercial']-=job.jobs;
    }
    for (const c of this.plotQueue) {
      const use=this.plan[c], spec=projects.get(use);
      if (!spec || this.pop[c]+this.jobs[c]>0) {this.plotQueue.delete(c);continue;}
      if (sites[c] || !this.plotFrontage(c)) continue;
      const sector=use===L.IND?'industrial':'commercial';
      const people=Math.max(0,Math.min(available.people,spec[1])), jobs=Math.max(0,Math.min(available[sector],spec[2]));
      if (!people && !jobs) continue;
      sites[c]={use,people,jobs,end:today+spec[0]};
      available.people-=people; available[sector]-=jobs; this.version++;
    }
    this.syncCompletedPlots(g,completed);
    return completed;
  };
  C.syncCompletedPlots = function(g,completed) {
    if(!completed || !g) return;
    this.updateStreets(); this.buildGraphs();
    g._graphsDirty=true; g._plotsChanged=true;
    if(g.model) {
      g.model.syncRoad();
      g.model.buildZones(); g.model.buildDemand(); g.model.wake(1);
    }
    g.touch();
  };
  C.plotText = function(c,clock) {
    const use=this.plan[c], job=this.buildSites?.[c], occupied=this.pop[c]+this.jobs[c]>0;
    const district=this.planDistricts.find(d=>d.id===this.planDistrict[c]);
    let status=labels.get(this.lu[c]) || '其他用地';
    if(job) status='正在建'+labels.get(job.use)+' · 还有 '+Math.max(0,job.end-day(clock))+' 个游戏日完工';
    else if(occupied) status='已建成 · '+(labels.get(this.lu[c]) || '建筑');
    else if(projects.has(use) && this.planPreview[c]) status='空地 · 已规划'+labels.get(use)+(this.plotFrontage(c)?'，等待需求':'，等待地面道路接入');
    const facility=(this.planFac || []).find(f=>f.at && this.cellAt(...f.at)===c);
    if(facility) status=facility.n;
    else if(!occupied && !job && !this.planPreview[c] && this.pickSandboxRoad(c%this.W+.5,Math.floor(c/this.W)+.5,.6)>=0) status='已建道路';
    return [district?.name || '未命名地块',status,'居民 '+Math.round(this.pop[c])+' 人 · 岗位 '+Math.round(this.jobs[c])+' 个','地块 '+c%this.W+'，'+Math.floor(c/this.W)];
  };
  const travelCache=new WeakMap();
  CM.travelCoverage = function(g) {
    const city=g&&g.city,model=g&&g.model;
    if(!city) return {road:0,bus:0,metro:0,travel:0,population:0};
    const stops=(g.busRoutes||[]).flatMap(r=>r.stops||[]),acc=model&&model.net&&model.net.acc,cellWalk=acc&&acc.cellWalk;
    const stopKey=stops.map(p=>p[0].toFixed(2)+','+p[1].toFixed(2)).join(';');
    const key=[city.version,model&&model.version,g.rev,stopKey].join('|'),cached=travelCache.get(g);
    if(cached&&cached.key===key)return cached.value;
    let total=0,roadPop=0,busPop=0,metroPop=0,travelPop=0;
    const r2=2.25*2.25,maxWalk=CM.CFG.walk.maxAccessM;
    for(let c=0;c<city.N;c++) {
      const p=city.pop[c]||0;if(p<=0)continue;
      total+=p;
      const road=city.street[c]===1||(city.plotFrontage&&city.plotFrontage(c));
      const x=c%city.W+.5,y=(c/city.W|0)+.5;
      let bus=false;
      for(const s of stops){const dx=x-s[0],dy=y-s[1];if(dx*dx+dy*dy<=r2){bus=true;break;}}
      const metro=!!cellWalk&&cellWalk[c]<=maxWalk;
      if(road)roadPop+=p;if(bus)busPop+=p;if(metro)metroPop+=p;if(road||bus||metro)travelPop+=p;
    }
    const value={road:total?roadPop/total:0,bus:total?busPop/total:0,metro:total?metroPop/total:0,travel:total?travelPop/total:0,population:total};
    travelCache.set(g,{key:key,value:value});return value;
  };
  C.roadDesignLevel = function(a,b,level='surface') {
    if (level!=='surface' || !a) return level;
    const n=Math.max(1,Math.ceil(Math.hypot(b[0]-a[0],b[1]-a[1])*8));
    for (let i=0;i<=n;i++) {
      const t=i/n,x=a[0]+(b[0]-a[0])*t,y=a[1]+(b[1]-a[1])*t,c=this.cellAt(x,y);
      if(c>=0 && (this.waterAt(x,y) || this.landFrac[c]<.5 || this.lu[c]===L.WATER)) return 'bridge';
    }
    return level;
  };
  C.applyPlotTerrain = function(c,kind) {
    const x=c%this.W,y=Math.floor(c/this.W),wet=kind==='water';
    for(let j=0;j<this.FS;j++) {
      const offset=(y*this.FS+j)*this.FW+x*this.FS;
      this.wmask.fill(wet?1:0,offset,offset+this.FS);
    }
    for(let j=0;j<this.BS;j++) for(let i=0;i<this.BS;i++) {
      const n=(y*this.BS+j)*this.BW+x*this.BS+i;
      if(wet || this.bmask[n]===3) this.bmask[n]=wet?3:0;
    }
    this.landMax[c]=this.landFrac[c]=wet?0:1;
    this.lu[c]=this.plan[c]=wet?L.WATER:kind==='hill'?L.HILL:L.RURAL;
    this.planPreview[c]=0; this.planDistrict[c]=0; this.isPark[c]=0; this.dirty.add(c);
  };
  C.refreshPlotTerrain = function(cells) {
    this.wsdf=CM.Geo.sdf(this.wmask,this.FW,this.FH);
    for(let c=0;c<this.N;c++) this.waterD[c]=this.waterDistAt(c%this.W+.5,Math.floor(c/this.W)+.5);
    for(const c of cells) {
      const x=c%this.W,y=Math.floor(c/this.W);
      for(let j=Math.max(0,y-2);j<=Math.min(this.H-1,y+2);j++) for(let i=Math.max(0,x-2);i<=Math.min(this.W-1,x+2);i++) {
        for(const q of [[i+1,j],[i,j+1],[i+1,j+1]]) {const e=this.edgeBetween(i,j,...q);this.eBlock[e]=this.edgeBlock(e);}
        const e=this.edgeBetween(i+1,j,i,j+1);this.eBlock[e]=this.edgeBlock(e);
      }
    }
    this.terrainVer++;this.geoVer++;this.version++;this._hillLimits=null;
  };
  C.paintTerrain = function(g,c,kind,size) {
    if(!this.emptySandbox || c<0 || !['fill','water','hill'].includes(kind)) return 0;
    const edited=[],x=c%this.W,y=Math.floor(c/this.W),r=Math.floor(size/2);
    const net=g.draft?.net || g.net, facilities=CM.Fac.list(this);
    for(let j=Math.max(0,y-r);j<=Math.min(this.H-1,y+r);j++) for(let i=Math.max(0,x-r);i<=Math.min(this.W-1,x+r);i++) {
      const k=j*this.W+i,px=i+.5,py=j+.5;
      if(this.protectedId[k] || (this.planPreview[k] && this.plan[k]!==L.RURAL) || this.street[k] || this.pop[k]+this.jobs[k]>0 || this.taken[k]>0) continue;
      if((g.draft?.roads || this.sandboxRoads).some(s=>CM.U.distToSeg(px,py,...s.a,...s.b)<1) ||
        facilities.some(f=>f.at && this.cellAt(...f.at)===k) || Object.values(net.stations).some(s=>this.cellAt(s.x,s.y)===k) ||
        Object.values(net.segments).some(s=>{const pts=CM.Metro.segGeom(net,s,this).pts;return pts.some((q,n)=>n && CM.U.distToSeg(px,py,...pts[n-1],...q)<.8);})) continue;
      if(kind==='fill' && this.landFrac[k]===1 && this.lu[k]!==L.HILL || kind==='hill' && (this.lu[k]===L.HILL || this.landFrac[k]<.5) || kind==='water' && this.landFrac[k]===0) continue;
      (this.terrainEdits ||= {})[k]=kind;this.applyPlotTerrain(k,kind);edited.push(k);
    }
    if(edited.length) {this.refreshPlotTerrain(edited);this.updateStreets();this.buildGraphs();g.model.syncRoad();g._graphsDirty=true;g._plotsChanged=true;g.touch();}
    return edited.length;
  };
})(window.CM);
