import {editDisk,listDisks} from "./storage.mjs";
self.onmessage=async({data})=>{
  try {
    if(data.action!=="list") await editDisk(data);
    self.postMessage({rows:await listDisks()});
  } catch(error) {self.postMessage({error:error.message,es:error.es});}
};
