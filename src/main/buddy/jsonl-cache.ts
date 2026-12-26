import { randomUUID } from 'node:crypto'
import { open, readFile } from 'node:fs/promises'
type Snapshot<T>={revision:string;inode:number;mtime:number;size:number;rows:T[];tail:Buffer;signature:Buffer}
const MAX_FILE=16*1024*1024
const MAX_TOTAL=32*1024*1024
/** Small append-only cache. Check inode, length, modification time and the
 * old tail before incremental parsing. Partial UTF-8/JSON lines are retained
 * until complete; a valid final line without newline remains visible. */
export class JsonlCache<T>{
  private cache=new Map<string,Snapshot<T>>()
  constructor(private parse:(line:string)=>T[]){}
  private decode(buffer:Buffer):T[]{
    return buffer.toString('utf8').split('\n').flatMap(line=>{
      if(!line.trim())return []
      try{return this.parse(line)}catch{return []}
    })
  }
  private remember(path:string,item:Snapshot<T>){
    this.cache.delete(path);this.cache.set(path,item)
    let bytes=Array.from(this.cache.values()).reduce((n,v)=>n+v.size,0)
    while(this.cache.size>12||bytes>MAX_TOTAL){
      const key=this.cache.keys().next().value
      if(key==null)break
      bytes-=this.cache.get(key)!.size;this.cache.delete(key)
    }
  }
  revision(path:string):string|undefined{return this.cache.get(path)?.revision}
  async read(path:string):Promise<T[]>{
    let file:Awaited<ReturnType<typeof open>>|undefined
    try{
      file=await open(path,'r')
      const st=await file.stat()
      if(st.size>MAX_FILE){this.cache.delete(path);return this.decode(await readFile(path))}
      let previous=this.cache.get(path)
      if(previous?.inode===st.ino&&previous.size===st.size&&previous.mtime===st.mtimeMs){
        this.remember(path,previous)
        return previous.rows.concat(this.decode(previous.tail))
      }
      if(previous&&previous.inode===st.ino&&st.size>previous.size){
        const check=Buffer.alloc(previous.signature.length)
        const {bytesRead}=await file.read(check,0,check.length,previous.size-check.length)
        if(bytesRead!==check.length||!check.equals(previous.signature))previous=undefined
      }else previous=undefined
      const offset=previous?.size??0
      const data=Buffer.alloc(st.size-offset)
      let read=0
      while(read<data.length){
        const result=await file.read(data,read,data.length-read,offset+read)
        if(!result.bytesRead)break
        read+=result.bytesRead
      }
      const appended=data.subarray(0,read)
      const combined=previous?Buffer.concat([previous.tail,appended]):appended
      const lastBreak=combined.lastIndexOf(10)
      const rows=(previous?.rows??[]).concat(lastBreak>=0?this.decode(combined.subarray(0,lastBreak+1)):[])
      const tail=Buffer.from(combined.subarray(lastBreak+1))
      const signature=Buffer.from(appended.length>=128?appended.subarray(-128):Buffer.concat([previous?.signature??Buffer.alloc(0),appended]).subarray(-128))
      const item={revision:previous?.revision??randomUUID(),inode:st.ino,mtime:st.mtimeMs,size:offset+read,rows,tail,signature}
      this.remember(path,item)
      return rows.concat(this.decode(tail))
    }catch{this.cache.delete(path);return []}
    finally{await file?.close().catch(()=>{})}
  }
}
