# Mac mini fan control and CPU temperature

- Research date: 2026-09-27.
- Machine: Mac mini, Apple M4 Pro, model `Mac16,11`. The machine has one fan: 1,000 RPM minimum, 4,900 RPM maximum.
- Tools: ThermalForge 0.2.2 (commit `8d9c62b`, <https://github.com/ProducerGuy/ThermalForge>) and MTPLX 2.9.2.
- Status: High Power Mode is on (`pmset -g` shows `powermode 2`). ThermalForge does not control the fan.

## Problem

Under heavy load, the CPU sensors (SMC keys `Tp0x`) show 101–111 °C. In Automatic mode, the fan stays at about 2,900 RPM. The goal is a longer machine life. More fan noise is permitted.

## Current decision

Use Apple High Power Mode. Do not run a ThermalForge profile.

If the CPU goes above approximately 100 °C in High Power Mode, use the ThermalForge menu bar app. Select the Max profile or the Smart profile. Refer to [Resume](#resume).

## Why ThermalForge did not stop the heat

ThermalForge sent the correct fan commands, but each command failed. The fan speed that you saw came from the Apple automatic control.

- `thermalforge watch` writes the fan speed directly to the SMC, and the write must run as root (`Sources/thermalforge/ThermalForge.swift:370`). The `watch` command ran without `sudo`, and no daemon was installed.
- The log `~/Library/Logs/ThermalForge/thermalforge-2026-09-27.log` shows `Fan command failed: setMax — Fan unlock failed ... Run with sudo`. Each `setRPM` command after it failed with the same error.
- After the failure, the log also shows `Override triggered: 107.9°C — fans maxed`. This line is false. The monitor writes it after a failed command (`Sources/ThermalForgeCore/ThermalMonitor.swift:183-187`). This is an upstream defect.
- The Balanced profile of `watch` stops at 60 % of the maximum speed, approximately 2,940 RPM (`Sources/ThermalForgeCore/Profile.swift:186`). Thus Balanced gives almost the same speed as Automatic mode, also when it has root.

## ThermalForge facts

### Profiles

| Profile | Behavior | Source |
| --- | --- | --- |
| Silent | Monitor only. Apple controls the fan. | `Profile.swift:173` |
| Balanced | 55 → 70 °C, ease-in curve, to 60 % | `Profile.swift:183` |
| Performance | 55 → 65 °C, linear, to 85 % (4,165 RPM) | `Profile.swift:194` |
| Max | 100 % (4,900 RPM) after 5 s above 65 °C | `Profile.swift:205` |
| Smart | Calibration curve, plus a boost when the temperature increases, 100 % above 85 °C | `ThermalMonitor.swift:301-399` |

All profiles set the fan to 100 % when a CPU or GPU sensor reaches 95 °C (`Profile.swift:272`, `ThermalMonitor.swift:181`).

### Parts

- The `watch` command and the menu bar app run the temperature loop (`ThermalMonitor`). Only these parts change the fan speed when the temperature changes.
- The daemon (`sudo thermalforge install`) has no temperature curve. It keeps the last fan command and runs it with root. Its 95 °C safety floor operates only when a fan command is held (`Sources/ThermalForgeCore/Daemon.swift:541-556`). It installs `/Library/LaunchDaemons/com.thermalforge.daemon.plist` and the socket `/var/run/thermalforge.sock`.
- `watch` offers only the built-in profiles. Smart is not a built-in profile (`Profile.swift:226`, `ThermalForge.swift:357`). Thus only the menu bar app can use the Smart profile and the calibration (`Sources/ThermalForgeApp/AppState.swift:371`).
- The menu bar app has a "Launch at Login" option. The app runs only while a user is logged in.
- When a command from the terminal holds the fan, the app pauses and shows "Fans held from Terminal" (README).

### Calibration

`thermalforge calibrate` ran with `sudo`. Thus the file is in the home directory of root: `/var/root/Library/Application Support/ThermalForge/calibration.json` (`Sources/ThermalForgeCore/Calibration.swift:115`). The app reads the file from the home directory of the user. Copy the file before you use Smart.

Calibration of 2026-09-05, mode `standard`. Each row gives the fan speed that holds the target temperature:

| Target temperature | Fan speed |
| --- | --- |
| 60 °C | 20 % |
| 65 °C | 20 % |
| 70 °C | 53 % |
| 75 °C | 65 % |
| 80 °C | 71 % |
| 85 °C | 75 % |

### MTPLX

- The MTPLX install built ThermalForge from source in `~/.mtplx/build/ThermalForge`. It put the command-line tool in `~/.mtplx/bin/thermalforge`. The menu bar app binary is in `.build/release/ThermalForgeApp`, but it is not installed.
- `mtplx max --on` says "Performance", but it runs `sudo -n thermalforge max` (`mtplx/thermal.py:191`). The fan stays at 4,900 RPM until `mtplx max --off`.
- The rule `/etc/sudoers.d/mtplx-thermalforge` lets MTPLX run `thermalforge` with `sudo` and no password.

## Apple modes

- Apple: "High Power Mode allows the fans to run at higher speeds." Mac mini with a Pro chip from 2024 or later has the mode (<https://support.apple.com/en-us/101613>).
- Tom's Hardware measured an M4 Pro in a Cinebench 2024 loop. The fan average was 3,035 RPM in Automatic mode and 4,549 RPM in High Power Mode (<https://www.tomshardware.com/desktops/mini-pcs/mac-mini-m4-pro-hands-on>).
- Apple does not publish the temperature at which High Power Mode increases the fan speed. ThermalForge Max gives 4,900 RPM at 65 °C. Thus the primary difference is the time of the increase, not the top speed.

## Temperature and machine life

The full notes and the calculation are in the research of this session. This section keeps the conclusions and the sources.

### Limits

- Apple publishes no maximum junction temperature (Tj max) and no throttle temperature for M-series chips. The Mac mini specifications give only a room temperature of 10–35 °C and a maximum continuous power of 155 W (<https://support.apple.com/en-us/121555>).
- Apple defines thermal states, not temperatures. In the `serious` and `critical` states, "Fans are running at maximum speed" (<https://developer.apple.com/documentation/foundation/processinfo/thermalstate-swift.enum>). Thus a fan at 2,900 RPM shows that macOS is not in these states.
- For comparison, Intel sets Tj max to 105 °C for Arrow Lake, a TSMC N3B product (secondary source: <https://www.tomshardware.com/pc-components/cpus/intel-core-ultra-9-285k-cpu-review>).

### The heat is intentional

No Apple statement gives a target temperature, but the measurements agree:

- Notebookcheck measured the M4 Pro Mac mini above 100 °C with fan capacity in reserve. The reviewers state that Apple permits these temperatures intentionally (<https://www.notebookcheck.com/Der-Apple-Mac-Mini-M4-Pro-im-Test-Kompakter-und-sparsamer-Desktop-PC-mit-Top-Performance-und-teuren-Upgrades.943322.0.html>).
- On the base M4 Mac mini, the fan stopped at 2,950 RPM, 45.1 dB(A), in the stress test. The fan reached 4,900 RPM, 59.4 dB(A), only with manual control (<https://www.notebookcheck.net/Apple-Mac-Mini-M4-review-Smaller-faster-and-louder.918832.0.html>).

### Chip wear

- Heat-driven wear (electromigration, oxide breakdown, NBTI) obeys the Arrhenius equation. With published activation energies of 0.5–0.9 eV, each +10 °C near 100 °C makes the wear 1.5–2.1 times faster. The factor applies only to the hours at that temperature. Sources for the activation energies: JPL Publication 09-33 (<https://nepp.nasa.gov/files/20273/09_102_5_JPL_White_Scaled%20CMOS%20Technology%20Reliability%20Users%20Guide%201_10.pdf>) and the Kioxia Reliability Handbook (<https://www.kioxia.com/content/dam/kioxia/en-jp/about/asset/reliability-handbook-e.pdf>).
- JEDEC JESD47I qualifies chips with 1000 h at 125 °C or more. The standard says that this test does not prove the lifetime (<https://www.guerrilla-rf.com/includes/pdfs/general/JESD47I.pdf>).
- No public data converts these factors into years for the M4 Pro.
- Solder joints wear from temperature cycles. JESD47I models the temperature difference (ΔT) and the number of cycles, not the peak temperature. More fan decreases the ΔT of each load cycle.

### Fan wear

- Fan manufacturers state that the grease life limits the fan life, and that temperature controls the grease life. Sources: Sanyo Denki (<https://techcompass.sanyodenki.com/en/training/cooling/fan_basic/003/index.html>), ebm-papst (<https://mag.ebmpapst.com/en/industries/refrigeration-ventilation/l10-formula-for-the-mechanical-service-life-of-fans_22847/>), and IBM in Electronics Cooling, 1996 (<https://www.electronics-cooling.com/1996/05/how-to-evaluate-fan-life/>).
- With the example values of IBM, a fan at 4,900 RPM instead of 2,900 RPM uses approximately 1.3 % more of its grease life. Apple does not publish the bearing type or the rated life of the fan.
- The ThermalForge README states that start and stop cycles are the "#1 cause of fan bearing wear". No primary source supports this. The Mac mini fan does not stop (1,000 RPM minimum), thus the claim does not apply.

### Conclusion

- 100–110 °C is in the range that Apple designed for. The risk in years is unknown.
- The risk increases with the number of hot hours. A load of some hours each week has a small effect. A load of many hours each day over years (LLM inference, rendering) gives a real, but not quantified, benefit from a lower temperature.
- More fan costs approximately +14 dB of noise and a small quantity of fan wear.

## Resume

### Measure High Power Mode

Start a heavy load. Then run this command. The command does not use `sudo`:

```sh
while true; do thermalforge status | jq -c '{rpm: .fans[0].actual_rpm, cpu: ([.temperatures | to_entries[] | select(.key | startswith("Tp")) | .value] | max)}'; sleep 5; done
```

To see the thermal state of macOS, run `pmset -g therm`.

If the CPU stays below approximately 100 °C, keep High Power Mode. If the CPU reaches 105–110 °C while the fan is below 4,900 RPM, install the ThermalForge app.

### Install the ThermalForge app

Run these commands. The setup script asks for the password one time. It builds the tool, installs the daemon, and copies the app to `/Applications`.

```sh
mtplx max --off
~/.mtplx/build/ThermalForge/setup.sh
mkdir -p ~/Library/Application\ Support/ThermalForge
sudo cp "/var/root/Library/Application Support/ThermalForge/calibration.json" ~/Library/Application\ Support/ThermalForge/
sudo chown "$USER" ~/Library/Application\ Support/ThermalForge/calibration.json
```

Then open ThermalForge from Spotlight. Select **Max** or **Smart**. Turn on **Launch at Login**.

### Go back to Apple control

```sh
thermalforge auto
```

To remove ThermalForge fully, run `sudo thermalforge uninstall`.

## Open items

- The upstream log line "fans maxed" appears after a failed command (`ThermalMonitor.swift:183-187`). No issue is open for it.
- The ThermalForge claim that start and stop cycles are the primary cause of bearing wear has no primary source.
