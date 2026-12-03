# suzanne.py -- a demonstration scene for Blender 2.49b's renderer, built through its own Python API.
#
#   blender -b /root/B.blend -P /root/suzanne.py -o /root/suzanne_ -F PNG -f 1
#   (tools/blender.mjs --run --file=tools/blender-demo/suzanne.py:/root/suzanne.py -b /root/B.blend -P ...)
#
# Three Suzannes -- chrome, glass and veined gold -- on a glossy floor among coloured glass marbles,
# under a sunset sky gradient, lit by a spot whose cone shows in the air (a halo), two coloured rim
# lights and a warm fill. Everything the renderer traces: mirror, refraction with its IOR, ray-traced
# shadows that colour through glass. The scene is saved as /root/suzanne.blend, to open in the interface.
import Blender
from Blender import Scene, Mesh, Material, Texture, Lamp, World, Modifier

# How much to ask of the renderer. A render here is single-threaded (PRISM's threads take turns), so
# start small and raise these one at a time, timing each.
SIZE = (320, 180)       # pixels
OSA = 5                 # oversampling: 0 (off), 5, 8, 11 or 16
SUBSURF = 1             # render subdivision levels for the Suzannes

sce = Scene.GetCurrent()
for ob in list(sce.objects):
	if ob.type in ('Mesh', 'Lamp'):
		sce.objects.unlink(ob)

def material(name, rgb, spec=0.6, hard=60, mirror=0.0, fresnel=0.0):
	m = Material.New(name)
	m.rgbCol = rgb
	m.spec = spec
	m.hard = hard
	if mirror:
		m.mode |= Material.Modes.RAYMIRROR
		m.rayMirr = mirror
		m.fresnelDepth = fresnel
	return m

def suzanne(name, x, turn, mat):
	me = Mesh.Primitives.Monkey()
	for f in me.faces:
		f.smooth = 1
	me.materials = [mat]
	ob = sce.objects.new(me, name)
	ob.setLocation(x, 0.0, 0.0)
	# the primitive looks up (+z): stand her up to look along -y, at the camera, then turn her a little
	ob.RotX = 1.5708
	ob.RotZ = turn
	sub = ob.modifiers.append(Modifier.Types.SUBSURF)
	sub[Modifier.Settings.LEVELS] = 2
	sub[Modifier.Settings.RENDLEVELS] = SUBSURF
	return ob

# chrome, on the left
chrome = material('Chrome', [0.25, 0.25, 0.28], spec=1.0, hard=200, mirror=0.92)
chrome.mirCol = [0.95, 0.95, 1.0]
suzanne('Chrome', -2.7, -0.35, chrome)

# veined gold, in the middle
gold = material('Gold', [1.0, 0.62, 0.15], spec=1.0, hard=120, mirror=0.3)
gold.specCol = [1.0, 0.85, 0.5]
gold.mirCol = [1.0, 0.75, 0.35]
marble = Texture.New('Veins')
marble.setType('Marble')
marble.noiseSize = 0.3
marble.turbulence = 8.0
gold.setTexture(0, marble, Texture.TexCo.ORCO, Texture.MapTo.COL)
gold.getTextures()[0].col = (0.45, 0.08, 0.02)
suzanne('Gold', 0.0, 0.0, gold)

# glass, on the right: refraction, a fresnel reflection, and a shadow that lets coloured light through
glass = material('Glass', [0.75, 0.95, 1.0], spec=1.0, hard=250, mirror=0.4, fresnel=3.0)
glass.mode |= Material.Modes.RAYTRANSP
glass.alpha = 0.08
glass.IOR = 1.45
glass.specTransp = 1.0
glass.transDepth = 4
glass.fresnelTrans = 1.2
suzanne('Glass', 2.7, 0.35, glass)

# marbles on the floor in front of them
marbles = [(-3.4, -1.6, 0.35, [1.0, 0.15, 0.3]), (-1.3, -2.1, 0.25, [0.2, 0.55, 1.0]),
           (0.9, -2.4, 0.3, [1.0, 0.8, 0.1]), (1.6, -1.3, 0.2, [0.3, 1.0, 0.45]),
           (3.6, -1.9, 0.4, [0.75, 0.3, 1.0]), (-0.4, -1.2, 0.18, [1.0, 0.5, 0.1])]
for i, (x, y, r, rgb) in enumerate(marbles):
	m = material('Marble%d' % i, rgb, spec=1.0, hard=180, mirror=0.25, fresnel=2.0)
	m.mode |= Material.Modes.RAYTRANSP
	m.alpha = 0.35
	m.IOR = 1.5
	m.transDepth = 3
	sp = Mesh.Primitives.UVsphere(24, 16, 2.0 * r)
	for f in sp.faces:
		f.smooth = 1
	sp.materials = [m]
	ob = sce.objects.new(sp, 'Marble%d' % i)
	ob.setLocation(x, y, -1.0 + r)

# the floor: dark and glossy, reflecting more at a grazing angle, with a faint cloud in it
plane = Mesh.Primitives.Plane(200.0)
plane.materials = [material('Floor', [0.08, 0.09, 0.14], spec=0.5, hard=40, mirror=0.75, fresnel=1.6)]
plane.materials[0].mode |= Material.Modes.TRANSPSHADOW
clouds = Texture.New('Haze')
clouds.setType('Clouds')
clouds.noiseSize = 1.5
plane.materials[0].setTexture(0, clouds, Texture.TexCo.ORCO, Texture.MapTo.COL)
plane.materials[0].getTextures()[0].col = (0.18, 0.12, 0.3)
floor = sce.objects.new(plane, 'Floor')
floor.setLocation(0.0, 0.0, -1.0)

# light: a spot from straight above the gold one, its cone visible in the air
key = Lamp.New('Spot', 'Key')
key.col = [1.0, 0.92, 0.8]
key.energy = 1.8
key.dist = 30.0
key.spotSize = 30.0
key.spotBlend = 0.35
key.mode |= Lamp.Modes['RayShadow'] | Lamp.Modes['Halo']
key.haloInt = 0.55
sce.objects.new(key, 'Key').setLocation(0.0, 0.3, 8.5)

def lamp(name, rgb, energy, at):
	la = Lamp.New('Lamp', name)
	la.col = rgb
	la.energy = energy
	la.dist = 25.0
	la.mode |= Lamp.Modes['RayShadow']
	sce.objects.new(la, name).setLocation(*at)

lamp('RimMagenta', [1.0, 0.2, 0.7], 1.6, (-7.0, 5.0, 3.5))
lamp('RimCyan', [0.2, 0.75, 1.0], 1.6, (7.0, 5.0, 3.0))
lamp('Fill', [1.0, 0.75, 0.55], 0.55, (2.0, -9.0, 4.0))

# the camera: low, in front, looking a little down at the three of them
for ob in sce.objects:
	if ob.type == 'Camera':
		ob.setLocation(0.0, -10.0, 1.6)
		ob.RotX = 1.5708 - 0.17
		ob.RotY = 0.0
		ob.RotZ = 0.0
		ob.getData().lens = 26.0
		sce.objects.camera = ob

# the world: a sunset gradient, deep blue overhead to orange at the horizon
w = World.GetCurrent()
w.skytype = 1                  # WO_SKYBLEND
w.hor = [0.95, 0.42, 0.18]
w.setZen([0.02, 0.03, 0.14])   # the `zen` attribute is documented, not implemented (World.c)
w.amb = [0.12, 0.1, 0.16]
w.mode &= ~16                  # no ambient occlusion: its samples are not reachable from Python

ctx = sce.getRenderingContext()
ctx.enableRayTracing(1)
ctx.enableShadow(1)
ctx.enableSky()
ctx.enableOversampling(OSA > 0)
if OSA:
	ctx.setOversamplingLevel(OSA)
ctx.imageSizeX(SIZE[0])
ctx.imageSizeY(SIZE[1])
ctx.setRenderWinSize(100)

Blender.Save('/root/suzanne.blend', 1)
