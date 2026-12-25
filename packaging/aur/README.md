# ALM on Arch Linux

`alm-bin` is the `.deb` of a release, repacked for pacman. It works on Omarchy too.

| File | What it is |
| --- | --- |
| `PKGBUILD.template`, `.SRCINFO.template` | The package, without its version and checksums |
| `render.mjs` | Fills them in from a version and its `.deb` |
| `no-self-update` | The file that keeps ALM from updating itself |

## Publish it

Each release has `alm_<version>_aur.tar.gz`, with the finished `PKGBUILD` and `.SRCINFO`. A nightly build has none, because `alm-bin` only follows the tagged releases. Nothing sends it to the AUR yet, so a maintainer does, once the release is public. SSH needs `User aur` for `aur.archlinux.org` in `~/.ssh/config`.

```sh
git clone ssh://aur.archlinux.org/alm-bin.git && cd alm-bin
tar -xzf ../alm_<version>_aur.tar.gz
makepkg --cleanbuild --syncdeps && makepkg --printsrcinfo | diff .SRCINFO -
git add PKGBUILD .SRCINFO && git commit --message "<version>" && git push
```

`pkgver` has no hyphen, because pacman allows none: `0.2.0-beta.1` becomes `0.2.0beta.1`, which pacman knows is older than `0.2.0`.

**Change both templates together.** The `diff` above says when they disagree.

## Who updates ALM

ALM looks for `no-self-update` in its own folder of resources, `/usr/lib/Artificial Light and Meatballs`. Where it finds that file, it never asks for an update, and *Check for Updates…* says to get the new version where this one came from. Otherwise it would replace files that belong to pacman or to dpkg.

- The `.deb` has the file, because `tauri.release.conf.json` puts it there.
- `alm-bin` writes its own, so it doesn't depend on the `.deb` for it.
- The AppImage and the apps for Mac and Windows don't have it, and update themselves.

What the file says doesn't matter. Any other package of ALM should have one too.
