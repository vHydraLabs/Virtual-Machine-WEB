import {text} from "./locale.mjs";

export function setupDisks(request,capacities) {
  const el=id=>document.getElementById(id);
  const dialog=el("disksDialog"), picker=el("diskList"), details=el("diskDetails");
  let rows=[], pending=false;
  const profileName=id=>document.querySelector('#profile option[value="'+id+'"]')?.textContent || id;
  const selected=()=>rows.find(row=>row.id===picker.value);
  function render() {
    const row=selected();
    details.hidden=!row;
    picker.disabled=pending || !rows.length;
    el("diskEmpty").hidden=pending || !!rows.length;
    el("diskChooser").hidden=!rows.length;
    if(!row) return;
    const size=row.bytes==null ? "—" : new Intl.NumberFormat(document.documentElement.lang,{maximumFractionDigits:2}).format(row.bytes/1024**2)+" MiB";
    el("diskInfo").textContent=[profileName(row.id),row.gib==null?"—":row.gib+" GiB",size+" "+(capacities?text("image length","de longitud de imagen"):text("allocated","asignados")),row.busy?text("In use","En uso"):""].filter(Boolean).join(" · ");
    el("diskName").value=row.name || profileName(row.id);
    const choices=capacities ? capacities.filter(v=>v>row.gib) : [];
    const bigger=capacities?el("diskSizes"):el("diskGrowTo");
    el("diskGrowTo").hidden=!!capacities;el("diskSizes").hidden=!capacities;
    if(capacities) bigger.replaceChildren(...choices.map(v=>new Option(v+" GiB",v)));
    else {bigger.min=row.gib+1;bigger.value=Math.min(row.gib+1,128);}
    for (const id of ["diskName","renameDisk","deleteDisk"]) el(id).disabled=pending || row.busy;
    el("growDisk").disabled=bigger.disabled=pending || row.busy || (capacities?!choices.length:row.gib>=128);
  }
  async function apply(data,keep) {
    if(pending) return;
    pending=true;el("diskIssue").textContent="";render();
    try {
      rows=await request(data);
      picker.replaceChildren(...rows.map(row=>new Option(row.name || profileName(row.id),row.id)));
      if(rows.some(r=>r.id===keep))picker.value=keep;
    } catch(error) {el("diskIssue").textContent=text(error.message,error.es);}
    finally {pending=false;render();}
  }
  const change=(action,extra={})=>{
    const row=selected();
    if(!row || row.busy || pending) return;
    return apply({action,id:row.id,expected:{gib:row.gib,name:row.name},...extra},row.id);
  };
  el("manageDisks").onclick=()=>{
    rows=[];picker.replaceChildren();dialog.showModal();apply({action:"list"});
  };
  el("closeDisks").onclick=()=>dialog.close();
  picker.onchange=render;
  el("renameDisk").onclick=()=>{
    const field=el("diskName");
    if(field.reportValidity()) change("rename",{name:field.value.trim()});
  };
  el("growDisk").onclick=()=>{
    const input=el(capacities?"diskSizes":"diskGrowTo");
    if(input.reportValidity())change("grow",{gib:Number(input.value)});
  };
  el("deleteDisk").onclick=()=>{
    const row=selected();
    if(!row)return;
    const name=row.name || profileName(row.id);
    if(confirm(text('Permanently delete “'+name+'” and all data on this virtual disk?', '¿Borrar «'+name+'» y todos los datos del disco de forma permanente?'))) change("delete");
  };
}
