# Roland V-160HD read-only adapter

The V-160HD uses a password-authenticated local Telnet session on TCP 8023. Connect an isolated show LAN and set the board's network password in its LAN Control menu. On the laptop, run `python3 -m unittest -v test_roland`, then `python3 roland.py <desk-ip>`. Enter the password locally at the prompt; it is not written to a file or printed. Telnet is not encrypted, so keep this on the dedicated show network.

The legacy control protocol uses newline-terminated ASCII commands. `VER;` reads firmware; `RQH` reads the documented program/preset selection parameters. Bench verification on firmware 3.02 returned actual model, firmware, program and preset raw values. The newer basic command syntax was not accepted by this firmware. No program/preview changes are implemented here.

[Roland support](https://support.roland.com/hc/en-us/articles/7816887053083-V-160HD-LAN-and-RS-232-Control-Tips) · [Legacy protocol and parameter map](https://static.roland.com/assets/media/pdf/V-160HD_Control_jpn04_W.pdf)
