package com.hrvtracker

import com.facebook.react.bridge.*
import com.yucheng.ycbtsdk.YCBTClient
import com.yucheng.ycbtsdk.response.BleScanResponse
import com.yucheng.ycbtsdk.response.BleConnectResponse
import com.yucheng.ycbtsdk.response.BleDataResponse
import com.yucheng.ycbtsdk.Constants
import com.yucheng.ycbtsdk.bean.ScanDeviceBean
import com.yucheng.ycbtsdk.response.BleRealDataResponse
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.util.HashMap
import org.json.JSONObject

class HRVModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String {
        return "HRVModule"
    }

    @ReactMethod
    fun initializeSdk(promise: Promise) {
        reactApplicationContext.runOnUiQueueThread {
            try {
                YCBTClient.initClient(reactApplicationContext, true)
                registerRealTimeCallback()
                android.util.Log.d("HRVModule", "SDK Init with RealTime support")
                promise.resolve(true)
            } catch (e: Exception) {
                promise.reject("SDK_ERROR", e.message)
            }
        }
    }

    @ReactMethod
    fun connectToRing(promise: Promise) {
        var hasFoundDevice = false
        
        // Ensure any previous scan is stopped before starting a new one
        YCBTClient.stopScanBle()
        
        // Timeout to prevent hanging if no devices are found
        val timeoutHandler = android.os.Handler(android.os.Looper.getMainLooper())
        val timeoutRunnable = Runnable {
            if (!hasFoundDevice) {
                YCBTClient.stopScanBle()
                promise.reject("NOT_FOUND", "No Health Ring (R01L) found nearby. Make sure it is charged and not connected to another app.")
            }
        }
        timeoutHandler.postDelayed(timeoutRunnable, 15000)

        // Find devices
        YCBTClient.startScanBle(object : BleScanResponse {
            override fun onScanResponse(i: Int, scanDeviceBean: ScanDeviceBean?) {
                if (scanDeviceBean != null && scanDeviceBean.deviceMac != null && !hasFoundDevice) {
                    val name = scanDeviceBean.deviceName ?: "Unknown"
                    android.util.Log.d("HRVModule", "Scanned device: $name MAC: ${scanDeviceBean.deviceMac}")
                    
                    if ((name.contains("R01", ignoreCase = true) || name.contains("Ring", ignoreCase = true)) && !name.contains("Redmi", ignoreCase=true)) {
                        android.util.Log.d("HRVModule", "Target device found: $name. Connecting...")
                        hasFoundDevice = true
                        timeoutHandler.removeCallbacks(timeoutRunnable)
                        YCBTClient.stopScanBle()
                        
                        connectWithMac(scanDeviceBean.deviceMac, promise)
                    }
                }
            }
        }, 6)
    }

    @ReactMethod
    fun connectToDevice(mac: String, promise: Promise) {
        YCBTClient.stopScanBle()
        connectWithMac(mac, promise)
    }

    private fun connectWithMac(mac: String, promise: Promise) {
        var isPromiseReturned = false
        val handler = android.os.Handler(android.os.Looper.getMainLooper())
        
        YCBTClient.connectBle(mac, object : BleConnectResponse {
            override fun onConnectResponse(code: Int) {
                android.util.Log.d("HRVModule", "onConnectResponse code: $code")
                
                if (isPromiseReturned) return

                when (code) {
                    Constants.BLEState.ReadWriteOK -> { // Code 10
                        android.util.Log.d("HRVModule", "Connection Success: ReadWriteOK")
                        isPromiseReturned = true
                        
                        // Automatic sync after connection
                        YCBTClient.settingTimeZone(null)
                        YCBTClient.settingUserInfo(175, 75, 1, 25, null)
                        
                        // Set HRV Monitor to be more aggressive (Type 1, 60 seconds)
                        // If 60 is too slow, we specify 1 (minute)
                        YCBTClient.settingHRVMonitor(1, 0, 23, 59, 1, null)
                        
                        // Force a data sync start if supported
                        YCBTClient.startCustomizeDataSync(0x01, null)
                        
                        promise.resolve(true)
                    }
                    Constants.BLEState.Disconnect -> { // Code 3
                        android.util.Log.d("HRVModule", "Connection State: Disconnected (Code 3)")
                        isPromiseReturned = true
                        promise.reject("DISCONNECTED", "Device disconnected (Code 3)")
                    }
                    Constants.BLEState.TimeOut -> { // Code 1
                        android.util.Log.d("HRVModule", "Connection State: TimeOut (Code 1)")
                        isPromiseReturned = true
                        promise.reject("TIMEOUT", "Connection timed out (Code 1)")
                    }
                    0 -> {
                        // In JL SDKs, 0 is often emitted early when establishing. We must ignore it 
                        // and let the SDK progress naturally to ReadWriteOK (10) without resolving early!
                        android.util.Log.d("HRVModule", "Connection State: Code 0 received. Ignoring so we can reach ReadWriteOK.")
                    }
                    6, 7, 8, 9 -> { // Connected, ServicesDiscovered, CharacteristicDiscovered, CharacteristicNotification
                        android.util.Log.d("HRVModule", "Connection State: $code (Waiting for ReadWriteOK...)")
                        // Wait for ReadWriteOK or the fallback timer
                        handler.postDelayed({
                            if (!isPromiseReturned) {
                                android.util.Log.d("HRVModule", "Fallback: Proceeding with state $code")
                                isPromiseReturned = true
                                promise.resolve(true)
                            }
                        }, 10000)
                    }
                    else -> {
                        android.util.Log.d("HRVModule", "Connection State: Intermediate code $code")
                    }
                }
            }
        })
        
        // Final safety timeout for total connection process
        handler.postDelayed({
            if (!isPromiseReturned) {
                isPromiseReturned = true
                promise.reject("CONNECTION_TIMEOUT", "Connection timed out. Please try again or toggle Bluetooth.")
            }
        }, 30000)
    }


    @ReactMethod
    fun stopScan(promise: Promise) {
        try {
            YCBTClient.stopScanBle()
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("STOP_SCAN_ERROR", e.message)
        }
    }

    @ReactMethod
    fun disconnectDevice(promise: Promise) {
        try {
            YCBTClient.disconnectBle()
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("DISCONNECT_ERROR", e.message)
        }
    }

    @ReactMethod
    fun getHrvData(promise: Promise) {
        // A more aggressive "wake up and sync" sequence
        // 1. Tell it to "Collect Latest" if possible
        YCBTClient.getHistoryOutline(object : BleDataResponse {
            override fun onDataResponse(code: Int, ratio: Float, resultMap: HashMap<*, *>?) {
                android.util.Log.d("HRVModule", "History Outline Code: $code")
                // 2. Sync
                YCBTClient.startCustomizeDataSync(0x01, object : BleDataResponse {
                    override fun onDataResponse(c: Int, r: Float, res: HashMap<*, *>?) {
                        android.util.Log.d("HRVModule", "Data Sync Code: $c")
                        // Wait for processing
                        android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({
                            fetchHistoryAndResolve(promise)
                        }, 1200)
                    }
                })
            }
        })
    }

    private fun fetchHistoryAndResolve(promise: Promise) {
        YCBTClient.healthHistoryData(Constants.DATATYPE.Health_HistoryAll, object : BleDataResponse {
            override fun onDataResponse(code: Int, ratio: Float, resultMap: HashMap<*, *>?) {
                android.util.Log.d("HRVModule", "History All (1289) Code: $code Data: $resultMap")
                if (code == 0 && resultMap != null) {
                    promise.resolve(mapToJson(resultMap).toString())
                } else {
                    // Try Heart specifically (1286) as fallback
                    YCBTClient.healthHistoryData(1286, object : BleDataResponse {
                        override fun onDataResponse(c: Int, r: Float, res: HashMap<*, *>?) {
                            if (c == 0 && res != null) {
                                promise.resolve(mapToJson(res).toString())
                            } else {
                                promise.resolve("{\"error\":\"No history\", \"code\":$c}")
                            }
                        }
                    })
                }
            }
        })
    }

    private fun mapToJson(map: Map<*, *>?): JSONObject {
        val json = JSONObject()
        if (map == null) return json
        for ((key, value) in map) {
            val keyStr = key.toString()
            when (value) {
                is Map<*, *> -> json.put(keyStr, mapToJson(value))
                is List<*> -> {
                    val array = org.json.JSONArray()
                    for (item in value) {
                        if (item is Map<*, *>) array.put(mapToJson(item))
                        else array.put(item)
                    }
                    json.put(keyStr, array)
                }
                else -> json.put(keyStr, value)
            }
        }
        return json
    }

    @ReactMethod
    fun scanDevices(promise: Promise) {
        val discoveredDevices = mutableMapOf<String, WritableMap>()
        
        val timeoutHandler = android.os.Handler(android.os.Looper.getMainLooper())
        val timeoutRunnable = Runnable {
            YCBTClient.stopScanBle()
            val resultArray = Arguments.createArray()
            discoveredDevices.values.forEach { resultArray.pushMap(it) }
            promise.resolve(resultArray)
        }
        
        // Scan for 10 seconds
        timeoutHandler.postDelayed(timeoutRunnable, 10000)

        YCBTClient.startScanBle(object : BleScanResponse {
            override fun onScanResponse(i: Int, scanDeviceBean: ScanDeviceBean?) {
                if (scanDeviceBean != null && scanDeviceBean.deviceMac != null) {
                    val mac = scanDeviceBean.deviceMac
                    if (!discoveredDevices.containsKey(mac)) {
                        val deviceMap = Arguments.createMap()
                        deviceMap.putString("name", scanDeviceBean.deviceName ?: "Unknown")
                        deviceMap.putString("mac", mac)
                        deviceMap.putInt("rssi", scanDeviceBean.deviceRssi)
                        discoveredDevices[mac] = deviceMap
                    }
                }
            }
        }, 6)
    }
    private var bluetoothGatt: android.bluetooth.BluetoothGatt? = null

    @ReactMethod
    fun connectGattFallback(mac: String, promise: Promise) {
        val adapter = android.bluetooth.BluetoothAdapter.getDefaultAdapter()
        val device = adapter.getRemoteDevice(mac)
        
        var isGattHandled = false
        reactApplicationContext.runOnUiQueueThread {
            try {
                bluetoothGatt?.disconnect()
                bluetoothGatt?.close()
                
                bluetoothGatt = device.connectGatt(reactApplicationContext, false, object : android.bluetooth.BluetoothGattCallback() {
                    override fun onConnectionStateChange(gatt: android.bluetooth.BluetoothGatt?, status: Int, newState: Int) {
                        if (newState == android.bluetooth.BluetoothProfile.STATE_CONNECTED) {
                            android.util.Log.d("HRVModule", "GATT Fallback: Connected to $mac")
                            if (!isGattHandled) {
                                isGattHandled = true
                                promise.resolve(true)
                            }
                        } else if (newState == android.bluetooth.BluetoothProfile.STATE_DISCONNECTED) {
                            android.util.Log.d("HRVModule", "GATT Fallback: Disconnected status: $status")
                            if (!isGattHandled) {
                                isGattHandled = true
                                promise.reject("GATT_DISCONNECTED", "GATT Disconnected with status $status")
                            }
                        }
                    }

                    override fun onServicesDiscovered(gatt: android.bluetooth.BluetoothGatt?, status: Int) {
                        // Not strictly needed for the wake-up handshake
                    }
                })

                android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({
                    if (!isGattHandled) {
                        isGattHandled = true
                        promise.reject("GATT_TIMEOUT", "GATT handshake timed out")
                    }
                }, 10000)
            } catch (e: Exception) {
                promise.reject("BLE_FALLBACK_ERROR", e.message)
            }
        }
    }

    @ReactMethod
    fun disconnectGattFallback(promise: Promise) {
        try {
            bluetoothGatt?.disconnect()
            bluetoothGatt?.close()
            bluetoothGatt = null
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("DISCONNECT_ERROR", e.message)
        }
    }

    private fun registerRealTimeCallback() {
        YCBTClient.appRegisterRealDataCallBack(object : BleRealDataResponse {
            override fun onRealDataResponse(type: Int, data: HashMap<*, *>?) {
                android.util.Log.d("HRVModule", "RealTime Data Received. Type: $type, Data: $data")
                if (data != null) {
                    val params = Arguments.createMap()
                    params.putInt("type", type)
                    
                    val dataMap = Arguments.createMap()
                    data.forEach { (key, value) ->
                        dataMap.putString(key.toString(), value.toString())
                    }
                    params.putMap("data", dataMap)
                    
                    sendEvent("onRealTimeData", params)
                }
            }
        })
    }

    private fun sendEvent(eventName: String, params: WritableMap?) {
        reactApplicationContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit(eventName, params)
    }

    @ReactMethod
    fun startRealTimeMeasure(type: Int, promise: Promise) {
        // Try multiple ways to start the stream
        YCBTClient.appRealDataFromDevice(type, 1, object : BleDataResponse {
            override fun onDataResponse(code: Int, ratio: Float, resultMap: HashMap<*, *>?) {
                android.util.Log.d("HRVModule", "appRealDataFromDevice Start Type $type Result: $code")
                if (code == 0) {
                    promise.resolve(true)
                } else {
                    // Fallback to appStartMeasurement
                    YCBTClient.appStartMeasurement(type, 1, object : BleDataResponse {
                        override fun onDataResponse(c: Int, r: Float, res: HashMap<*, *>?) {
                            android.util.Log.d("HRVModule", "appStartMeasurement Start Type $type Result: $c")
                            if (c == 0) {
                                promise.resolve(true)
                            } else {
                                promise.reject("MEASURE_ERROR", "Failed to start measurement: $c")
                            }
                        }
                    })
                }
            }
        })
    }

    @ReactMethod
    fun stopRealTimeMeasure(type: Int, promise: Promise) {
        YCBTClient.appRealDataFromDevice(type, 0, null)
        YCBTClient.appStartMeasurement(type, 0, object : BleDataResponse {
            override fun onDataResponse(code: Int, ratio: Float, resultMap: HashMap<*, *>?) {
                promise.resolve(true)
            }
        })
    }

    @ReactMethod
    fun triggerAllRealData(promise: Promise) {
        try {
            // 1. Broad Real-Time activation
            YCBTClient.getAllRealDataFromDevice(object : BleDataResponse {
                override fun onDataResponse(code: Int, ratio: Float, resultMap: HashMap<*, *>?) {
                    android.util.Log.d("HRVModule", "getAllRealDataFromDevice Code: $code")
                }
            })
            
            // Activate Comprehensive (1546) and ECG/HRV (1776) 
            // Method 1: appRealDataFromDevice
            YCBTClient.appRealDataFromDevice(1546, 1, object : BleDataResponse {
                override fun onDataResponse(code: Int, ratio: Float, resultMap: HashMap<*, *>?) {}
            })
            YCBTClient.appRealDataFromDevice(1776, 1, object : BleDataResponse {
                override fun onDataResponse(code: Int, ratio: Float, resultMap: HashMap<*, *>?) {}
            })
            
            // Method 2: appStartMeasurement
            YCBTClient.appStartMeasurement(1546, 1, object : BleDataResponse {
                override fun onDataResponse(code: Int, ratio: Float, resultMap: HashMap<*, *>?) {
                    android.util.Log.d("HRVModule", "appStartMeasurement 1546 Code: $code")
                }
            })
            YCBTClient.appStartMeasurement(1776, 1, object : BleDataResponse {
                override fun onDataResponse(code: Int, ratio: Float, resultMap: HashMap<*, *>?) {
                    android.util.Log.d("HRVModule", "appStartMeasurement 1776 Code: $code")
                }
            })
            
            promise.resolve(true)
        } catch (e: Exception) {
            android.util.Log.e("HRVModule", "Error in triggerAllRealData", e)
            promise.reject("START_LIVE_ERROR", e.message)
        }
    }

    @ReactMethod
    fun stopLivePolling(promise: Promise) {
        // Stop all common streams
        YCBTClient.getAllRealDataFromDevice(object: BleDataResponse {
            override fun onDataResponse(c: Int, r: Float, res: java.util.HashMap<*, *>?) {}
        })
        YCBTClient.appStartMeasurement(1546, 0, null)
        YCBTClient.appStartMeasurement(1776, 0, null)
        YCBTClient.appStartMeasurement(1539, 0, null)
        promise.resolve(true)
    }

    @ReactMethod
    fun syncTime(promise: Promise) {
        YCBTClient.settingTimeZone(object : BleDataResponse {
            override fun onDataResponse(code: Int, ratio: Float, resultMap: HashMap<*, *>?) {
                if (code == 0) promise.resolve(true)
                else promise.reject("SYNC_ERROR", "Time sync failed: $code")
            }
        })
    }

    @ReactMethod
    fun addListener(eventName: String) {}

    @ReactMethod
    fun removeListeners(count: Int) {}
}
