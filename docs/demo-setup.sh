# Sourced by docs/demo.tape. Makes synthetic demo data in a temporary folder:
# a NAS photo folder and a USB backup drive that share some photos.
SWEEPALOME_SRC="$(pwd)/src/cli.mjs"
sweepalome() { node "$SWEEPALOME_SRC" "$@"; }
cd "$(mktemp -d)"
mkdir -p nas/photos/2025 nas/photos/2026 usb-blue/old-backup
i=0; for n in beach dog sunset hike cake snow; do i=$((i+1)); head -c $((300000 + i*91234)) /dev/urandom > nas/photos/2025/$n.jpg; done
for n in birthday garden concert; do head -c 812345 /dev/urandom > nas/photos/2026/$n.jpg; done
cp nas/photos/2025/beach.jpg nas/photos/2025/dog.jpg nas/photos/2025/sunset.jpg usb-blue/old-backup/
cp nas/photos/2026/garden.jpg usb-blue/old-backup/IMG_0412.jpg
head -c 700001 /dev/urandom > usb-blue/old-backup/only-here.jpg
