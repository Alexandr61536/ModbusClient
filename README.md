# ModbusClient
## About
This program implements Modbus client. It can operate 0x03 and 0x10 functions only. Journal is stored in logfile and web view lets monitoring tags state.
## Configuration
After the first start config file will be created.
- logFilePath - Path to the log file (default: ./log)
- webView.port - Port of the web view server (default: 3001)
- debug - Debug mode (default: false)
- defaultTags - Default tags values (default: Array(256).fill(Array(1000).fill(0)))
## Testing
There is modrssim.vb file in root. It contains script for emulation of modbus servers using ModRSsim (ModRSsim2).
## Starting
`node index.js`