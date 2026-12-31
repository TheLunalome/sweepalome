# Render from the repository root with VHS (https://github.com/charmbracelet/vhs): vhs docs/demo.tape
# Uses synthetic data only: a NAS photo folder and a USB backup drive.
Output docs/demo.gif
Set FontSize 16
Set Width 1400
Set Height 620
Set Theme "Catppuccin Mocha"
Set TypingSpeed 35ms
Hide
Type ". docs/demo-setup.sh && clear" Enter
Show
Type "# Scan the NAS today" Enter
Type "sweepalome scan --root nas --machine nas --details --hash-all --out scan-nas" Enter
Sleep 1.5s
Type "# Scan the USB backup drive, then unplug it" Enter
Type "sweepalome scan --root usb-blue --machine usb-blue --details --hash-all --out scan-usb && rm -rf usb-blue" Enter
Sleep 1.5s
Type "ls" Enter
Sleep 1s
Type "# Compare later, with the drive gone" Enter
Type "sweepalome merge --summary-only --out totals scan-nas/catalog.jsonl scan-usb/catalog.jsonl && cat totals/summary.json" Enter
Sleep 4s
