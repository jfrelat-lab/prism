# suzanne.py -- a demonstration scene for Blender 2.49b's renderer, built through its own Python API.
#
#   blender -b /root/B.blend -P /root/suzanne.py -o /root/suzanne_ -F PNG -f 1
#   (tools/blender.mjs --run --file=tools/blender-demo/suzanne.py:/root/suzanne.py -b /root/B.blend -P ...)
#
# The startup scene's cube makes way for Suzanne, subdivided and smoothed, in a marble material that
# reflects a little; she stands on a mirror floor with a clouds texture, under a lamp with ray-traced
# shadows and a fill light, in a world with ambient occlusion -- at the quality the constants below ask. The scene
# is saved as /root/suzanne.blend, to open in the interface.
import Blender
from Blender import Scene, Mesh, Material, Texture, Lamp, World, Modifier, Mathutils

# How much to ask of the renderer. A render here is single-threaded (PRISM's threads take turns), so
# start small and raise these one at a time, timing each.
SIZE = (320, 240)       # pixels
OSA = 5                 # oversampling: 0 (off), 5, 8, 11 or 16
AO = False              # ambient occlusion in the world
SUBSURF = 1             # render subdivision levels for Suzanne

sce = Scene.GetCurrent()
for ob in list(sce.objects):
	if ob.type == 'Mesh':
		sce.objects.unlink(ob)

# Suzanne
me = Mesh.Primitives.Monkey()
for f in me.faces:
	f.smooth = 1
suz = sce.objects.new(me, 'Suzanne')
suz.setLocation(0.0, 0.0, 0.0)
# the primitive looks up (+z): stand her up, looking along -y, then turn her to the camera (from +x -y)
suz.RotX = 1.5708
suz.RotZ = 0.85
mods = suz.modifiers
sub = mods.append(Modifier.Types.SUBSURF)
sub[Modifier.Settings.LEVELS] = 2
sub[Modifier.Settings.RENDLEVELS] = SUBSURF

marble = Texture.New('Marble')
marble.setType('Marble')
marble.noiseSize = 0.35
marble.turbulence = 6.0
skin = Material.New('Skin')
skin.rgbCol = [0.95, 0.45, 0.12]
skin.spec = 0.8
skin.hard = 90
skin.mode |= Material.Modes.RAYMIRROR
skin.rayMirr = 0.15
skin.setTexture(0, marble, Texture.TexCo.ORCO, Texture.MapTo.COL)
mt = skin.getTextures()[0]
mt.col = (0.35, 0.05, 0.4)
me.materials = [skin]

# the floor: a mirror with clouds in it
plane = Mesh.Primitives.Plane(24.0)
floor = sce.objects.new(plane, 'Floor')
floor.setLocation(0.0, 0.0, -1.0)
clouds = Texture.New('Clouds')
clouds.setType('Clouds')
clouds.noiseSize = 0.6
ground = Material.New('Ground')
ground.rgbCol = [0.85, 0.88, 0.95]
ground.spec = 0.3
ground.mode |= Material.Modes.RAYMIRROR
ground.rayMirr = 0.4
ground.setTexture(0, clouds, Texture.TexCo.ORCO, Texture.MapTo.COL)
gt = ground.getTextures()[0]
gt.col = (0.2, 0.3, 0.55)
plane.materials = [ground]

# light: the startup lamp with ray-traced shadows, and a soft blue fill from the other side
for ob in sce.objects:
	if ob.type == 'Lamp':
		la = ob.getData()
		la.mode |= Lamp.Modes['RayShadow']
		la.energy = 1.2
		ob.setLocation(4.0, -2.0, 6.0)
fill = Lamp.New('Lamp', 'Fill')
fill.col = [0.55, 0.65, 1.0]
fill.energy = 0.5
fob = sce.objects.new(fill, 'Fill')
fob.setLocation(-5.0, -3.0, 3.0)

# the world: a horizon colour and ambient occlusion
w = World.GetCurrent()
w.hor = [0.05, 0.06, 0.1]
w.setZen([0.0, 0.0, 0.0])      # the `zen` attribute is documented, not implemented (World.c)
w.amb = [0.25, 0.25, 0.3]
if AO:
	w.mode |= 16

ctx = sce.getRenderingContext()
ctx.enableRayTracing(1)
ctx.enableShadow(1)
ctx.enableOversampling(OSA > 0)
if OSA:
	ctx.setOversamplingLevel(OSA)
ctx.imageSizeX(SIZE[0])
ctx.imageSizeY(SIZE[1])
ctx.setRenderWinSize(100)

Blender.Save('/root/suzanne.blend', 1)
