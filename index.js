const fs = require("fs");
const net = require("net");
const http = require("http");
const path = require("path");

class ModbusServer {
    /**
     * ModbusServer constructor
     * @constructor
     * @param {string} configPath - Path to config file
     */
    constructor(configPath) {
        this.configPath = configPath;
        this.config = this.loadConfig();
        const dump = this.getTagsDump();
        this.tags = dump ? dump : Array(256).fill(this.config.defaultTags);
        this.tcpServer = null;
        this.connections = new Map();

        this.startWebView();
    }

    /**
     * @typedef {Object} ConfigData
     * @property {string} logFilePath Path to logfile
     * @property {Object} webView WebView socket info
     * @property {string} webView.port WebView port
     * @property {boolean} debug Debug mode flag
     * @property {number[]} defaultTags Default tags value array
     */

    /**
     * Config file loader
     * @returns {ConfigData} Info from config file
     */
    loadConfig() {
        try {
            const configData = fs.readFileSync(this.configPath, 'utf8');
            return JSON.parse(configData);
        } catch (error) {
            this.log("No config in directory, using defaults");
            const defaultConfig = {
                "logFilePath": "./log",
                "webView": {
                    "port": "3000"
                },
                "debug": false,
                "defaultTags": new Array(256).fill(Array(1000).fill(0)),
            };
            this.saveConfig(defaultConfig);
            return defaultConfig;
        }
    }

    /**
     * Config file writer
     * @param {ConfigData} config Info for config file
     */
    saveConfig(config = null) {
        const configToSave = config || this.config;
        fs.writeFileSync(this.configPath, JSON.stringify(configToSave, null, 2));
    }

    /**
     * Logger
     * @param {string} message Message string
     * @param {boolean} debug Show only in debug mode
     */
    log (message, debug) {
        if (!this.config) return
        if (debug && !this.config.debug) return;
        const timestamp = (new Date()).toISOString();
        const logMessage = `[${timestamp}] ${message}`;
        
        console.log(logMessage);

        fs.appendFileSync(this.config.logFilePath, logMessage + '\n');
    }

    /**
     * @typedef {Object} DeviceConfig
     * @property {number} id Device ID
     * @property {string} host Device hostname
     * @property {string} port Device socket port
     */

    /**
     * Creates connection with device
     * @param {DeviceConfig} deviceConfig Device info
     */
    connectToDevice(deviceConfig) {
        const { id, host, port } = deviceConfig;
        
        const socket = new net.Socket();
        
        socket.connect(port, host, () => {
            this.log(`Connecting to device ${id} on ${host}:${port}`);
            this.connections.set(id, socket);
        });

        socket.on('data', (data) => {

        });

        socket.on('close', () => {
            this.log(`Connection with device ${id} closed`);
            this.connections.delete(id);
            setTimeout(() => this.connectToDevice(deviceConfig), 5000);
        });

        socket.on('error', (err) => {
            this.log(`Error connectiong device ${id}:`, err.message);
        });

        return socket;
    }

    /**
     * Creates connection with device
     * @param {number} deviceId Device ID
     * @param {number[]} command Modbus command
     */
    sendCommand(deviceId, command) {
        const socket = this.connections.get(deviceId);
        
        if (!socket || socket.destroyed) {
            this.log(`No connection with device ${deviceId}`);
        }

        return new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                if (socket)
                    socket.removeListener('data', responseHandler);
                reject(()=>this.log(`Device ${deviceId} response timeout`));
            }, 3000);

            const responseHandler = (data) => {
                clearTimeout(timeout);
                if (socket)
                    socket.removeListener('data', responseHandler);
                resolve(data);
            };

            socket.on('data', responseHandler);
            socket.write(command);
        });
    }

    /**
     * Creates connection with devices with delay
     * @param {DeviceConfig[]} devices Devices info
     * @param {number} delay Delay in ms
     */
    async connectDevicesSequentially(devices, delay = 100) {
        for (let device of devices) {
            await new Promise(resolve => setTimeout(resolve, delay));
            this.connectToDevice(device);
        }
    }

    /**
     * Starts devices polling
     * @param {DeviceConfig[]} devices Devices info
     */
    async startPolling(devices) {
        await this.connectDevicesSequentially(devices, 100);
        devices.forEach(device => {           
            setInterval(async () => {
                try {
                    let command = this.getTags(device.id, 0, 1000);
                    const response = await this.sendCommand(device.id, command);
                    this.handleResponse(device.id, response, command);

                    let commands = this.setTags(device.id, 0, 1000, ...this.tags[device.id].map((x, i) => 
                        ((device.id * 1000 + x%1000 + i)) % 65536
                    ));

                    for (let command of commands) {
                        let requestDelay = 100;
                        let response = await this.sendCommand(device.id, command);
                        this.handleResponse(device.id, response, command);
                        await new Promise(resolve => setTimeout(resolve, requestDelay));
                    }   
                } catch (err) {
                    console.error(`Polling error ${device.id}:`, err.message);
                }
            }, 5000);
        });
    }

    /**
     * Modbus response handler
     * @param {number} deviceId Device ID
     * @param {number[]} data Modbus response
     * @param {number[]} request Modbus request
     */
    handleResponse(deviceId, data, request) {
        switch (Array.from(data)[1]) {
            case 3:
                return this.handle0x03Response(deviceId, data, request);
            case 16:
                return this.handle0x10Response(deviceId, data, request);
        }

    }

    /**
     * Modbus function 0x03 response handler
     * @param {number} deviceId Device ID
     * @param {number[]} data Modbus response
     * @param {number[]} request Modbus request
     */
    handle0x03Response(deviceId, data, request) {
        let refactoredData = [];
        let arrayedData = Array.from(data);
        refactoredData.push(
            [arrayedData[0], 0],
            [arrayedData[1], 0],
            [arrayedData[2], 0],
        );
        refactoredData.push(
            ...arrayedData.slice(3, arrayedData.length - 2).map((x, i) => i % 2 === 0 ? [x, 1] : [x, 2])
        );
        
        refactoredData.push(
            [arrayedData[arrayedData.length - 2], 1],
            [arrayedData[arrayedData.length - 1], 2],
        );

        let result = this.parsePDU(refactoredData);
        if (!result) {
            this.log(`Response from device ${deviceId} for function ${data[1]} has errors`);
            return null;
        }

        this.log(`Response from device ${result.slaveId} for function ${result.functionId}: ${this.Uint8ClampedArrayToHexStringArray(result.data)}`, true);

        let startRegister = (request[2] << 8) + request[3];
        this.log(`Registers of ${result.slaveId}: ${result.data.slice(1).map((x, i) => i+startRegister + ": " + x).join("  ")}`);
        this.tags[result.slaveId] = result.data.slice(1);
        this.dumpTags();

        return result
    }

    /**
     * Modbus function 0x10 response handler
     * @param {number} deviceId Device ID
     * @param {number[]} data Modbus response
     * @param {number[]} request Modbus request
     */
    handle0x10Response(deviceId, data, request) {
        let refactoredData = [];
        let arrayedData = Array.from(data);
        
        refactoredData.push(
            [arrayedData[0], 0],
            [arrayedData[1], 0],
        );
        refactoredData.push(
            ...arrayedData.slice(2, arrayedData.length - 2).map((x, i) => i % 2 === 0 ? [x, 1] : [x, 2])
        );
        
        refactoredData.push(
            [arrayedData[arrayedData.length - 2], 1],
            [arrayedData[arrayedData.length - 1], 2],
        );

        let result = this.parsePDU(refactoredData);
        if (!result) {
            this.log(`Response from device ${deviceId} for function ${data[1]} has errors`);
            return null;
        }

        this.log(`Response from device ${result.slaveId} for function ${result.functionId}: ${this.Uint8ClampedArrayToHexStringArray(result.data)}`, true);

        this.log(`Registers of ${result.slaveId} from ${result.data[0]} to ${result.data[0] + result.data[1] - 1} are written`);

        return result
    }

    /**
     * Modbus command builder
     * @param {number} slaveId Slave device ID
     * @param {numbe} functionId Function ID
     * @param {...*} args Function arguments
     */
    makePDU(slaveId, functionId, ...args) {
        const untypedArray = [
            slaveId,
            functionId
        ];

        for (let arg of args) {
            if (arg[1] === 1)
                untypedArray.push(arg[0]);
            if (arg[1] === 2)
                untypedArray.push(arg[0] >> 8, arg[0] &  255);
        }

        let data = new Uint8ClampedArray(untypedArray);

        let crc = this.CRC_16(data);

        untypedArray.push(crc & 255, crc >> 8);

        let PDU = new Uint8ClampedArray(untypedArray);

        return PDU;
    }

    /**
     * Modbus command parser
     * @param {number[]} PDU Modbus PDU
     */
    parsePDU(PDU) {
        let result = {
            slaveId:    PDU[0][0],
            functionId: PDU[1][0],
            data:       [],
        }

        let validatablePart = PDU.slice(0, PDU.length - 2).map(x=>x[0]);
        let data = PDU.slice(2, PDU.length - 2);
        let crc = (PDU[PDU.length - 1][0] << 8) + PDU[PDU.length - 2][0];

        for (let i in data) {
            // one-byte value
            if (data[i][1] === 0) result.data.push(data[i][0])
            // high-byte value
            if (data[i][1] === 1) result.data.push((data[i][0] << 8) + data[parseInt(i) + 1][0]);
            // low-byte value (already pushed)
            if (data[i][i] === 2) {}
        }

        if (this.validateCRC_16(validatablePart, crc)) {
            return result;
        }
        
        return null;
    }

    /**
     * Converts number to 16-number uppercase string
     * @param {number} number Source number
     */
    toHexString(number) {
        return number.toString(16).toUpperCase().padStart(2, 0);
    }

    /**
     * Converts Uint8ClampedArray to 16-number uppercase string array
     * @param {number[]} array Source Uint8ClampedArray
     */
    Uint8ClampedArrayToHexStringArray(array) {
        return Array.from(array).map(x=>this.toHexString(x));
    }

    /**
     * Formes commend for Modbus function 0x03
     * @param {number} slaveId Slave device ID
     * @param {number} offset Starting tags offset
     * @param {number} number Quantity of tags
     */
    getTags(slaveId, offset, number) {
        let request = this.makePDU(slaveId, 3, [offset, 2], [number, 2]);
        this.log(`Asking ${slaveId} from tag ${offset} for ${number} tags`);
        this.log(`Formed PDU: ${this.Uint8ClampedArrayToHexStringArray(request)}`, true);
        return request
    }

    /**
     * Formes commend for Modbus function 0x10
     * @param {number} slaveId Slave device ID
     * @param {number} offset Starting tags offset
     * @param {number} number Quantity of tags
     * @param {...*} values Target values for tags
     */
    setTags(slaveId, offset, number, ...values) {
        if (number < 100) {
            let request = this.makePDU(slaveId, 0x10, [offset, 2], [number, 2], [number*2, 1], ...(values.map(x=>[x, 2])));
            this.log(`Setting to ${slaveId} from tag ${offset} for ${number} tags values ${values}`);
            this.log(`Formed PDU: ${this.Uint8ClampedArrayToHexStringArray(request)}`, true);
            return [request]
        }
        let requests = []
        for (let i = 0; i < Math.ceil(number / 100); i++) {
            let upperScope = (100*(i+1) > number ? number : 100*(i+1)) - 1;
            let scopes = [i*100, upperScope];

            requests.push(
                this.makePDU(
                    slaveId, 
                    0x10, 
                    [scopes[0], 2], 
                    [upperScope - scopes[0] + 1, 2], 
                    [(upperScope - scopes[0] + 1)*2, 1], 
                    ...(values.map(x=>[x, 2])).slice(scopes[0], scopes[1] + 1),
                )
            )
        }
        return requests
    }

    /**
     * Formes CRC-16 for message
     * @param {number[]} message Modbus PDU
     */
    CRC_16(message) {
        let crc = 0xFFFF;

        for (let i = 0; i < message.length; i++) {
            crc ^= message[i];
            
            for (let j = 0; j < 8; j++) {
                crc = crc & 0x0001 ? (crc >> 1) ^ 0xA001 : crc = crc >> 1;
            }
        }
        
        return crc;
    }

    /**
     * Checks CRC-16 of message
     * @param {number[]} message Modbus PDU
     * @param {number} crc CRC-16 of the message
     */
    validateCRC_16(message, crc) {
        return this.CRC_16(message) === crc;
    }

    /**
     * Methon for statics requests serving
     * @param {import('http').IncomingMessage} req Client request
     * @param {import('http').ServerResponse} res Server response
     */
    serveStatic(req, res) {
        const { method, url } = req;
        const FRONTEND_DIR = './frontend';

        if (url.startsWith('/api')) return;

        const mimeTypes = {
            '.html': 'text/html',
            '.css': 'text/css',
            '.js': 'text/javascript',
            '.json': 'application/json',
            '.png': 'image/png',
            '.jpg': 'image/jpg',
            '.gif': 'image/gif',
            '.ico': 'image/x-icon'
        };

        let filePath = req.url === '/' ? '/index.html' : req.url;
        filePath = path.join(FRONTEND_DIR, filePath);
        
        const extname = path.extname(filePath);
        const contentType = mimeTypes[extname] || 'text/plain';
        
        fs.readFile(filePath, (_, data) => {
            res.writeHead(200, { 'Content-Type': contentType });
            res.end(data);
        });
    }

    /**
     * Methon for API requests serving
     * @param {import('http').IncomingMessage} req Client request
     * @param {import('http').ServerResponse} res Server response
     */
    serveApi(req, res) {
        const { method, url } = req;

        if (method !== 'GET') {
            res.writeHead(405, { 'Content-Type': 'text/plain' });
            res.end('Method Not Allowed');
            return;
        }

        if (url.startsWith('/api')) {
            this.handleApiRequest(req, res);
            return;
        }
    }

    /**
     * Methon for API requests handling
     * @param {import('http').IncomingMessage} req Client request
     * @param {import('http').ServerResponse} res Server response
     */
    handleApiRequest(req, res) {
        const splitedUrl = req.url.split('/');
        const deviceId = splitedUrl[splitedUrl.length - 1]
        const data = {
            tags: this.tags[deviceId],
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
        return;
    }

    /**
     * Starts web view server
     */
    startWebView() {
        const PORT = this.config.webView.port;

        const server = http.createServer((req, res) => {
            this.serveApi(req, res);
        
            this.serveStatic(req, res);
            
        });

        server.listen(PORT, () => {
            this.log(`Web view server running at ${PORT} port`);
        });
    }

    /**
     * Dumps tags into file
     */
    dumpTags() {
        fs.promises.writeFile('tags.json', JSON.stringify(this.tags)).then(()=>
            this.log("Tags dumped", true)
        ).catch(()=>
            this.log("Error dumping tags", true)
        )
    }

    /**
     * Gets tags from dump file
     */
    getTagsDump() {
        try {
            let dump = JSON.parse(fs.readFileSync('tags.json', 'utf-8'));
            this.log("Got tags dump")
            return dump; 
        }
        catch {
            this.log("No tags dump file", true);
            return null
        }
    }
}


if (require.main === module) {
    const configPath = process.argv[2] || 'config.json';
    const server = new ModbusServer(configPath);

    const devices = []
    // for (let i = 1; i < 3; i++) {
    //     devices.push({ id: i, host: '127.0.0.1', port: "502" })
    // }
    devices.push({ id: 1, host: '127.0.0.1', port: "502" })
    server.startPolling(devices);
}

module.exports = ModbusServer;