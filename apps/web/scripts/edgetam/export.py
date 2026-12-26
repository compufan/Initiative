"""
EdgeTAM (Meta, Apache-2.0) in vier ONNX-Graphen ohne Gewichte zerlegen.

Einmalig von Hand laufen lassen, in einem leeren Ordner, mit dem Original
(huggingface.co/yonigozlan/EdgeTAM-hf, Stand c266ce53) in `tamhf/`:

    pip install torch transformers==4.57.6 timm onnx onnxruntime
    python export.py        # schreibt g/*.onnx und g/plan.json

`g/` gehört dann hierher. Das Paket baut `scripts/edgetam.mjs` beim Bauen der
App: Es holt die Gewichte aus dem Original und legt sie nach `plan.json` ab.

- 512 statt 1024 Punkte Kantenlänge, 3 Bilder und 8 Zeiger im Gedächtnis:
  auf zehn DAVIS-Szenen gleich gut wie 7 und 16, bei halber Rechenzeit.
- BatchNorm bleibt stehen (PRESERVE), sonst passten die Gewichte nicht mehr
  zum Original.
"""
import torch,torch.nn as nn,torch.nn.functional as F
import transformers.models.edgetam_video.modeling_edgetam_video as E
from transformers import EdgeTamVideoModel,AutoConfig
MASKE={'m':None}; _alt=E.eager_attention_forward
def _att(module,q,k,v,attention_mask=None,scaling=1.,dropout=0.,**kw):
    if isinstance(module,E.EdgeTamVideoRoPECrossAttention): attention_mask=MASKE['m']
    return _alt(module,q,k,v,attention_mask,scaling,0.,**kw)
E.eager_attention_forward=_att
def modell(kante=1024,pfad='tamhf'):
    c=AutoConfig.from_pretrained(pfad); g=kante//16
    if kante!=1024:
        c.image_size=kante;c.vision_config.backbone_feature_sizes=[[g*4]*2,[g*2]*2,[g]*2]
        c.memory_attention_rope_feat_sizes=[g,g]
        c.prompt_encoder_config.image_size=kante
        c.vision_config.backbone_config.model_args=dict(getattr(c.vision_config.backbone_config,'model_args',None) or {})
    m=EdgeTamVideoModel.from_pretrained(pfad,config=c,attn_implementation='eager').eval()
    m.requires_grad_(False);return m
class Bild(nn.Module):
    def __init__(s,m): super().__init__();s.m=m
    def forward(s,px):
        f,p,_,_=s.m.get_image_features(px);g=s.m.backbone_feature_sizes
        return tuple(x.permute(1,2,0).reshape(1,-1,*h) for x,h in zip(f,g))
class Schritt(nn.Module):
    def __init__(s,m,n=7):
        super().__init__();s.m=m;s.n=n;g=m.backbone_feature_sizes[-1]
        with torch.no_grad(): p=m.get_image_features(torch.zeros(1,3,m.image_size,m.image_size))[1][-1]
        s.register_buffer('pos',p.clone(),persistent=False)
        t=m.memory_temporal_positional_encoding.reshape(-1,1,64);s.register_buffer('zeit',torch.cat([t[-1:],t[:n-1]]).clone(),persistent=False)
import onnx,onnxruntime as ort,numpy as np,os,sys
os.makedirs('p',exist_ok=True);os.makedirs('g',exist_ok=True)
N,P=3,8
m=modell(512);B=Bild(m)
class Erinnern(nn.Module):
    def __init__(s,m): super().__init__();s.x=Schritt(m,N);s.m=m
    def forward(s,f2,mem,zeiger,mg,zg):
        X=s.x;m=s.m;gilt=torch.cat([mg.reshape(-1,1).expand(N,512).reshape(-1),zg.reshape(-1,1).expand(P,4).reshape(-1)])
        MASKE['m']=((1.-gilt)*-1e4).reshape(1,1,1,-1)
        me=torch.cat([mem.reshape(-1,1,64),zeiger.reshape(-1,1,64)]);mp=torch.cat([(s.mp+X.zeit).reshape(-1,1,64),torch.zeros(P*4,1,64)])
        x=m.memory_attention(current_vision_features=f2.flatten(2).permute(2,0,1),current_vision_position_embeddings=X.pos,memory=me,memory_posision_embeddings=mp,num_object_pointer_tokens=P*4,num_spatial_memory_tokens=N)
        return x.squeeze(1).permute(0,2,1).reshape(1,256,32,32)
class Kopf(nn.Module):
    """maske: 1x1x128x128 (Eingang des Maskenhinweises), mit: 1 = Anfang aus einer Maske, 0 = Verfolgen"""
    def __init__(s,m): super().__init__();s.m=m;s.register_buffer('pe',m.get_image_wide_positional_embeddings().clone(),persistent=False)
    def forward(s,f0,f1,x,maske,mit):
        m=s.m;pt=torch.zeros(1,1,1,2);lb=-torch.ones(1,1,1,dtype=torch.int32)
        sp,ohne=m.prompt_encoder(input_points=pt,input_labels=lb,input_boxes=None,input_masks=None)
        _,mitm=m.prompt_encoder(input_points=pt,input_labels=lb,input_boxes=None,input_masks=maske)
        d=mitm*mit+ohne*(1.-mit)
        l,iou,tok,da=m.mask_decoder(image_embeddings=x,image_positional_embeddings=s.pe,sparse_prompt_embeddings=sp,dense_prompt_embeddings=d,multimask_output=True,high_resolution_features=[f0,f1])
        g=(da.reshape(1,1)>0).float();z=m.object_pointer_proj(tok.reshape(3,256))*g+m.no_object_pointer.reshape(1,256)*(1.-g)
        return l.reshape(1,3,128,128),iou.reshape(3),z,da.reshape(1)
class Merken(nn.Module):
    def __init__(s,m): super().__init__();s.m=m
    def forward(s,f2,p):
        """p: Wahrscheinlichkeit 0..1, 1x1x512x512"""
        m=s.m;a,b=m.memory_encoder(f2,p*20.-10.)
        a,b=m.spatial_perceiver(a,b);return a.reshape(1,512,64),b.reshape(1,512,64)
px=torch.randn(1,3,512,512)
with torch.no_grad():
    f=[t.clone() for t in B(px)];ma=torch.zeros(1,1,512,512);ma[...,150:300,100:260]=1
    M=Merken(m);a,b=M(f[2],ma);E_=Erinnern(m);E_.register_buffer('mp',b.clone(),persistent=False);K=Kopf(m)
    mem=torch.zeros(N,512,64);mem[0]=a;zz=torch.zeros(P,256);mg=torch.zeros(N);mg[0]=1;zg=torch.zeros(P);zg[0]=1
    x=E_(f[2],mem,zz,mg,zg);nul=torch.zeros(1,1,128,128)
    J=[('bild',B,(px,),['bild'],['f0','f1','f2']),('erinnern',E_,(f[2],mem,zz,mg,zg),['f2','mem','zeiger','memgilt','zeigergilt'],['x']),('kopf',K,(f[0],f[1],x,nul,torch.zeros(1)),['f0','f1','x','maske','mit'],['masken','guete','zeiger','da'])
       ,('merken',type('M2',(nn.Module,),{'__init__':lambda s:(nn.Module.__init__(s),setattr(s,'k',M))[0],'forward':lambda s,*a:s.k(*a)[0]})(),(f[2],ma),['f2','p'],['mem'])]
    ges=0
    for n,mod,e,i,o in J:
        torch.onnx.export(mod.eval(),e,f'p/{n}.onnx',input_names=i,output_names=o,dynamo=False,opset_version=17,training=torch.onnx.TrainingMode.PRESERVE)
        s=mod(*e);s=s if isinstance(s,tuple) else (s,)
        r=ort.InferenceSession(f'p/{n}.onnx',providers=['CPUExecutionProvider']).run(None,dict(zip(i,[t.numpy() for t in e])))
        g=onnx.load(f'p/{n}.onnx');k=0
        ges+=os.path.getsize(f'p/{n}.onnx')/1e6
        print(n,'Abw',[float(np.abs(u-v.numpy()).max()) for u,v in zip(r,s)],{q.op_type for q in g.graph.node}&{'BatchNormalization','Dropout'})
    print('gesamt',round(ges,1))

# ---------- Gewichte herausnehmen ----------
import json,struct,hashlib
from onnx import numpy_helper as nh,helper as oh,TensorProto as TP
b=open('tamhf/model.safetensors','rb').read();L=struct.unpack('<Q',b[:8])[0];K=json.loads(b[8:8+L]);base=8+L;H={}
for k,v in K.items():
    if k=='__metadata__' or v['dtype']!='F32': continue
    a=np.frombuffer(b,np.float32,int(np.prod(v['shape'])),base+v['data_offsets'][0]).reshape(v['shape'])
    H.setdefault(hashlib.md5(a.tobytes()).digest(),(k,0))
    if a.ndim==2: H.setdefault(hashlib.md5(a.T.copy().tobytes()).digest(),(k,1))
plan=[];wo={};pos=0
for n in('bild','erinnern','kopf','merken'):
    M=onnx.load(f'p/{n}.onnx');g=M.graph;da={};kopf=[];um={}
    def ersetzen(A,alt):
        """liefert Ausgabename (f32) fuer das Feld A"""
        global pos
        h=hashlib.md5(A.tobytes()).digest();key=(h,A.shape)
        if key in da: return da[key]
        nm=f'g{len(da)}';t=TP();t.name=nm+'h';t.data_type=TP.FLOAT16;t.dims.extend(A.shape)
        if h in H:
            q=H[h]
            if q not in wo: wo[q]=(pos,A.size*2);plan.append([q[0],q[1],A.size]);pos+=A.size*2
            t.data_location=TP.EXTERNAL
            for a,v in(('location','w'),('offset',str(wo[q][0])),('length',str(wo[q][1]))): e=t.external_data.add();e.key=a;e.value=v
        else: t.raw_data=A.astype(np.float16).tobytes()
        g2.append(t);kopf.append(oh.make_node('Cast',[nm+'h'],[nm],to=TP.FLOAT));da[key]=nm;return nm
    g2=[];rest=[]
    for w in g.initializer:
        A=nh.to_array(w)
        if A.dtype==np.float32 and A.size>=64: um[w.name]=ersetzen(A,w.name)
        else: rest.append(w)
    nodes=[]
    for q in g.node:
        if q.op_type=='Constant' and q.attribute[0].name=='value':
            A=nh.to_array(q.attribute[0].t)
            if A.dtype==np.float32 and A.size>=64: um[q.output[0]]=ersetzen(A,'');continue
        nodes.append(q)
    for q in nodes:
        for i,x in enumerate(q.input):
            if x in um: q.input[i]=um[x]
        q.doc_string='';q.name=''
    del g.initializer[:];g.initializer.extend(rest+g2);del g.node[:];g.node.extend(kopf+nodes);del g.value_info[:];M.doc_string=''
    open(f'g/{n}.onnx','wb').write(M.SerializeToString());print(n,len(M.SerializeToString()),len(da))
json.dump(plan,open('g/plan.json','w'),separators=(',',':'));print('Gewichte',pos)
