import sys,os,bpy
from pathlib import Path
here=Path(__file__).resolve().parent
rigger_dir=here/'engines'/'Rigger'
if rigger_dir.exists():
    try:
        sys.path.insert(0, str(rigger_dir))
        import rigger
        rigger.register()
        print('OEMK Rigger',rigger.bl_info['version'])
    except Exception as ex:
        print('OEMK Rigger atlandi:', ex)
args=sys.argv[sys.argv.index('--')+1:]
if args:
    bpy.ops.import_scene.gltf(filepath=str(Path(args[0]).resolve()))
    arms=[x for x in bpy.context.scene.objects if x.type=='ARMATURE']
    for rig in arms: rig.show_in_front=True
    print('OEMK Import',[(a.name,len(a.data.bones)) for a in arms],[(a.name,tuple(a.frame_range)) for a in bpy.data.actions])
    if len(args)>1:
        bpy.ops.wm.save_as_mainfile(filepath=str(Path(args[1]).resolve()))
