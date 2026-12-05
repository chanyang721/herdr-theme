# Theme integration

The authoring tools, references, media, checks and upstream README in this directory
come from [Daniel White's sprite-stacking](https://github.com/danielwh2/sprite-stacking/tree/9cdad390731c235c1fab6f743f5e1c0d6647e23d). The included MIT license applies to those files.

With Python, Pillow and NumPy installed, run
`python extras/sprite-stacking/bake_session_pets.py` from the theme checkout to
rebuild the four themed SVG masks used by the session pets mod. At runtime
Herdr loads the baked icons through its existing pose and tint selection.
For the four-view slicer, normal and emissive maps, rigging and interactive
preview tools, see [the upstream README](README.md).
