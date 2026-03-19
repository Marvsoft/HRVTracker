import React, {useState, useEffect} from 'react';
import {
  SafeAreaView,
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  ActivityIndicator,
  NativeModules,
  PermissionsAndroid,
  Platform,
  Alert,
  ScrollView,
  NativeEventEmitter,
} from 'react-native';

const hrvEmitter = new NativeEventEmitter(NativeModules.HRVModule);

const App = () => {
  const [hrvData, setHrvData] = useState<string | null>(null);
  const [hrData, setHrData] = useState<string | null>(null);
  const [rrData, setRrData] = useState<string | null>(null);
  const [bpData, setBpData] = useState<string | null>(null);
  
  const [lastHrvTime, setLastHrvTime] = useState<string>('');
  const [isRefreshing, setIsRefreshing] = useState(false);
  
  const [isConnecting, setIsConnecting] = useState(false);
  const [isConnected, setIsConnected] = useState(false);
  const [targetDevice, setTargetDevice] = useState<string | null>(null);
  const [debugData, setDebugData] = useState<string>('No real-time events yet');
  const [packetCount, setPacketCount] = useState(0);
  const [lastType, setLastType] = useState<number | null>(null);
  const [scannedDevices, setScannedDevices] = useState<any[]>([]);
  const [isScanning, setIsScanning] = useState(false);
  const [isLive, setIsLive] = useState(false);
  const [reTriggerCount, setReTriggerCount] = useState(0);

  useEffect(() => {
    const subscription = hrvEmitter.addListener('onRealTimeData', (event) => {
      console.log('RealTime Event:', event);
      const data = event.data;
      if (!data) return;
      
      setDebugData(`LIVE [${event.type}]: ${JSON.stringify(data)}`);
      setIsLive(true);
      setPacketCount(prev => prev + 1);
      setLastType(event.type);
      
      // Auto-expire live status if no data for 60 seconds
      if ((global as any).liveTimeout) clearTimeout((global as any).liveTimeout);
      (global as any).liveTimeout = setTimeout(() => setIsLive(false), 60000);

      setLastHrvTime('LIVE');
      
      // 1. HRV
      const hrvVal = data.hrvValue || data.hrv || data.hrv_value || data.hrvData || data.hrvAvg || data.hrv_val;
      if (hrvVal && Number(hrvVal) > 0) {
        setHrvData(`${hrvVal} ms`);
      } else if (hrvVal === '0' || hrvVal === 0) {
        setHrvData('SYNCING');
      }

      // 2. Heart Rate
      const hrVal = data.heartValue || data.heartRate || data.hrValue || data.heart_value || data.hr || data.currentHr || data.heart_val;
      if (hrVal && Number(hrVal) > 0) {
        setHrData(`${hrVal} bpm`);
      }

      // 3. Respiratory Rate
      const rrVal = data.respiratoryRateValue || data.respiratoryRate || data.brValue || data.br || data.respValue || data.currentBr || data.respiration || data.br_val || data.respiratory;
      if (rrVal && Number(rrVal) > 0) {
        setRrData(`${rrVal} /min`);
      } else if (!rrVal || rrVal === '0' || rrVal === 0) {
        setRrData('SYNCING');
      }

      // 4. Blood Pressure
      const sbp = data.SBPValue || data.SBP || data.currentSbp || data.bloodSBP;
      const dbp = data.DBPValue || data.DBP || data.currentDbp || data.bloodDBP;
      if (sbp && dbp && Number(sbp) > 0 && Number(dbp) > 0) {
          setBpData(`${sbp}/${dbp}`);
      }
    });

    return () => {
      subscription.remove();
      if ((global as any).liveTimeout) clearTimeout((global as any).liveTimeout);
      if ((global as any).watchdog) clearInterval((global as any).watchdog);
    };
  }, []);

  // --- Watchdog to keep live data running ---
  useEffect(() => {
      if (isConnected && !isScanning) {
          let lastPkt = 0;
          (global as any).watchdog = setInterval(() => {
              if (packetCount === lastPkt && isConnected) {
                  console.log('Watchdog: Live data stuck. Re-triggering...');
                  NativeModules.HRVModule.triggerAllRealData().catch(() => {});
                  setReTriggerCount(prev => prev + 1);
              }
              lastPkt = packetCount;
          }, 30000); // Check every 30 seconds
      }
      return () => {
          if ((global as any).watchdog) clearInterval((global as any).watchdog);
      };
  }, [isConnected, isScanning, packetCount]);

  const requestPermissions = async () => {
    if (Platform.OS === 'android') {
      const granted = await PermissionsAndroid.requestMultiple([
        PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
        PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
        PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
      ]);
      return (
        granted['android.permission.ACCESS_FINE_LOCATION'] === PermissionsAndroid.RESULTS.GRANTED ||
        granted['android.permission.BLUETOOTH_SCAN'] === PermissionsAndroid.RESULTS.GRANTED
      );
    }
    return true;
  };

  const startDiscovery = async () => {
    if (isConnected) {
        Alert.alert('Already Connected', 'Please disconnect before scanning for new devices.');
        return;
    }
    setIsScanning(true);
    setScannedDevices([]);
    try {
      const hasPerms = await requestPermissions();
      if (!hasPerms) {
        setIsScanning(false);
        Alert.alert('Permissions Required', 'Bluetooth and Location permissions are required.');
        return;
      }
      await NativeModules.HRVModule.initializeSdk();
      const devices = await NativeModules.HRVModule.scanDevices();
      setScannedDevices(devices);
    } catch (e: any) {
      console.error('Scan failed:', e);
      Alert.alert('Scan Failed', e?.message || 'Unknown error');
    } finally {
      setIsScanning(false);
    }
  };

  const [isFallbackMode, setIsFallbackMode] = useState(false);

  const connectToSpecificDevice = async (device: any) => {
    if (isConnecting || isConnected) return;
    
    setIsConnecting(true);
    setIsFallbackMode(false);
    setTargetDevice(`Waking up ring...`);
    try {
        // Handshake: Wake up ring with standard BLE then hand it to SDK
        try {
            await NativeModules.HRVModule.connectGattFallback(device.mac);
            await new Promise(resolve => setTimeout(resolve, 800));
            await NativeModules.HRVModule.disconnectGattFallback();
            await new Promise(resolve => setTimeout(resolve, 400));
        } catch (hErr) {}

        setTargetDevice(`SDK Connecting to ${device.name}...`);
        await NativeModules.HRVModule.connectToDevice(device.mac);
        setIsConnected(true);
        setTargetDevice(device.name);
        
        try {
            await NativeModules.HRVModule.triggerAllRealData();
        } catch (mErr) {
            console.warn('Auto-live trigger failed', mErr);
        }

        await getHrvData();
        
    } catch (e: any) {
        console.warn('SDK Failed, falling back...', e);
        setTargetDevice(`SDK Error. Falling back...`);
        try {
            await NativeModules.HRVModule.connectGattFallback(device.mac);
            setIsConnected(true);
            setIsFallbackMode(true);
            setTargetDevice(`${device.name} (Basic Connection)`);
            setDebugData(`Error: ${e?.message || 'SDK Connection Failed'}`);
            Alert.alert('Connected (Basic)', 'Connected via standard Bluetooth. HRV data is only supported in SDK mode.');
        } catch (fallbackError: any) {
            Alert.alert('Connection Failed', 'Ring is not responding. Please toggle Bluetooth.');
            setTargetDevice(null);
        }
    } finally {
        setIsConnecting(false);
    }
  };

  const connectToRing = async () => {
    if (isConnected) return;
    setIsConnecting(true);
    setTargetDevice('Auto-Searching...');
    try {
      const hasPerms = await requestPermissions();
      if (!hasPerms) {
        setIsConnecting(false);
        setTargetDevice(null);
        Alert.alert('Permissions Required', 'Bluetooth and Location permissions are required.');
        return;
      }
      await NativeModules.HRVModule.initializeSdk();
      await NativeModules.HRVModule.connectToRing();
      
      setIsConnected(true);
      setTargetDevice('R01L Ring Connected');
      try {
          await NativeModules.HRVModule.triggerAllRealData();
      } catch (mErr) {
          console.warn('Auto-live trigger failed', mErr);
      }
      await getHrvData();
    } catch (e: any) {
      console.error('Failed to connect:', e);
      Alert.alert('Auto-Connect Failed', e?.message || 'No target ring found. Try scanning and selecting from the list.');
      setTargetDevice(null);
    } finally {
        setIsConnecting(false);
    }
  };

  const getHrvData = async () => {
    setIsRefreshing(true);
    try {
      // 1. Nudge the ring (Start & Stop live PPG to force latest sensor reading)
      try {
          await NativeModules.HRVModule.triggerAllRealData();
          // Give it 1 second to pulse the sensors
          await new Promise(r => setTimeout(r, 1000));
      } catch (nudgeErr) {
          console.warn('Nudge failed, proceeding with history fetch', nudgeErr);
      }

      const result = await NativeModules.HRVModule.getHrvData();
      console.log('History Response:', result);
      
      let parsed: any = null;
      try {
          const cleaned = result?.replace(/=/g, ':') || '';
          parsed = JSON.parse(cleaned);
      } catch (e) {
          // Fallback to manual key search if JSON fails
          const hrvM = result.match(/hrvValue[:=](\d+)/i);
          if (hrvM) setHrvData(`${hrvM[1]} ms`);
          setIsRefreshing(false);
          return;
      }

      if (parsed) {
          const list = parsed.data || parsed.list || (Array.isArray(parsed) ? parsed : null);
          if (list && list.length > 0) {
              // CRITICAL: Sort by startTime descending so list[0] is latest
              const sorted = [...list].sort((a, b) => (b.startTime || 0) - (a.startTime || 0));
              
              let fHrv = 0, fHr = 0, fRr = 0, fSbp = 0, fDbp = 0, fTime = 0;
              
              for (const item of sorted) {
                  if (!fHrv && item.hrvValue > 0) { fHrv = item.hrvValue; fTime = item.startTime; }
                  if (!fHr && item.heartValue > 0) fHr = item.heartValue;
                  if (!fRr && item.respiratoryRateValue > 0) fRr = item.respiratoryRateValue;
                  if (!fSbp && item.SBPValue > 0) fSbp = item.SBPValue;
                  if (!fDbp && item.DBPValue > 0) fDbp = item.DBPValue;
                  
                  if (fHrv && fHr && fRr && fSbp && fDbp) break;
              }
              
              if (fHrv) setHrvData(`${fHrv} ms`);
              if (fHr) setHrData(`${fHr} bpm`);
              if (fRr) setRrData(`${fRr} /min`);
              if (fSbp && fDbp) setBpData(`${fSbp}/${fDbp}`);
              
              if (fTime) {
                  const d = new Date(fTime);
                  setLastHrvTime(`${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`);
              }
          }
      }
    } catch (err) {
      console.error('Refresh Error:', err);
    } finally {
      setIsRefreshing(false);
    }
  };

  const stopScan = async () => {
    try {
      await NativeModules.HRVModule.stopScan();
      setIsConnecting(false);
      setIsScanning(false);
    } catch (e: any) {
      console.error('Failed to stop scan:', e);
    }
  };

  const disconnectFromRing = async () => {
    try {
      if (isFallbackMode) {
          await NativeModules.HRVModule.disconnectGattFallback();
      } else {
          await NativeModules.HRVModule.disconnectDevice();
      }
      setIsConnected(false);
      setHrvData(null);
      setIsFallbackMode(false);
    } catch (e: any) {
      console.error('Failed to disconnect:', e);
    }
  };

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.title}>Health Ring Dashboard</Text>
        <Text style={styles.subtitle}>HRV Monitor & Scanner</Text>
      </View>

      <ScrollView style={styles.contentScroll} contentContainerStyle={styles.contentContainer}>
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Device Status</Text>
          {isConnecting ? (
            <View style={{alignItems: 'center'}}>
              <ActivityIndicator size="small" color="#007AFF" />
              <Text style={{marginTop: 10, color: '#007AFF'}}>{targetDevice}</Text>
            </View>
          ) : (
            <Text
              style={[
                styles.statusText,
                {color: isConnected ? '#34C759' : '#FF3B30'},
              ]}>
              {isConnected ? targetDevice : 'Disconnected'}
            </Text>
          )}
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Real-time Metrics</Text>
          <View style={{flexDirection: 'row', width: '100%', justifyContent: 'space-around'}}>
            <View style={{alignItems: 'center', minHeight: 80, justifyContent: 'center'}}>
              {hrvData === 'SYNCING' ? (
                 <View style={{alignItems: 'center', height: 57, justifyContent: 'center'}}>
                     <ActivityIndicator size="small" color="#007AFF" />
                     <Text style={{fontSize: 14, color: '#007AFF', marginTop: 8, fontWeight: '600'}}>Sync...</Text>
                 </View>
              ) : (
                 <Text style={styles.hrvValue}>{hrvData ? hrvData.split(' ')[0] : '--'}</Text>
              )}
              <Text style={styles.unitText}>HRV (ms)</Text>
            </View>
            <View style={{alignItems: 'center', minHeight: 80, justifyContent: 'center'}}>
              <Text style={styles.hrvValue}>{hrData ? hrData.split(' ')[0] : '--'}</Text>
              <Text style={styles.unitText}>HR (bpm)</Text>
            </View>
          </View>
          <View style={{flexDirection: 'row', width: '100%', justifyContent: 'space-around', marginTop: 20}}>
            <View style={{alignItems: 'center', minHeight: 80, justifyContent: 'center'}}>
              {rrData === 'SYNCING' ? (
                 <View style={{alignItems: 'center', height: 57, justifyContent: 'center'}}>
                     <ActivityIndicator size="small" color="#34C759" />
                     <Text style={{fontSize: 14, color: '#34C759', marginTop: 8, fontWeight: '600'}}>Sync...</Text>
                 </View>
              ) : (
                 <Text style={styles.hrvValue}>{rrData ? rrData.split(' ')[0] : '--'}</Text>
              )}
              <Text style={styles.unitText}>Resp (RR)</Text>
            </View>
            <View style={{alignItems: 'center', minHeight: 80, justifyContent: 'center'}}>
              <Text style={styles.hrvValue}>{bpData || '--/--'}</Text>
              <Text style={styles.unitText}>BP (Sys/Dia)</Text>
            </View>
          </View>

          {isConnected && (
              <View style={{marginTop: 15, alignItems: 'center'}}>
                  <View style={{flexDirection: 'row', alignItems: 'center', marginBottom: 5}}>
                      <View style={{width: 8, height: 8, borderRadius: 4, backgroundColor: isLive ? '#34C759' : '#8E8E93', marginRight: 6}} />
                      <Text style={{fontSize: 12, fontWeight: '700', color: isLive ? '#34C759' : '#8E8E93'}}>
                          {isLive ? `LIVE STREAM [T:${lastType}] (${packetCount} pkts)` : `STANDBY (History Only)`}
                      </Text>
                  </View>
                  <Text style={{fontSize: 10, color: '#8E8E93'}}>
                    {isLive ? `Reading sensors... (Auto-Restarts: ${reTriggerCount})` : `Last Reading at: ${lastHrvTime || '--:--'}`} | Sync: {new Date().toLocaleTimeString()}
                  </Text>
              </View>
          )}
        </View>

        <View style={[styles.card, {width: '100%', alignItems: 'stretch'}]}>
          <View style={{flexDirection: 'row', justifyContent: 'space-between', width: '100%', marginBottom: 15}}>
            <Text style={styles.cardTitle}>Available Devices</Text>
            {isScanning && <ActivityIndicator size="small" color="#007AFF" />}
          </View>
          
          <View style={{width: '100%'}}>
            {scannedDevices.length > 0 ? (
              scannedDevices.map((dev, idx) => (
                <View key={idx} style={styles.deviceItem}>
                  <View style={{flex: 1, paddingRight: 10}}>
                    <Text style={styles.deviceName}>{dev.name}</Text>
                    <Text style={styles.deviceMac}>{dev.mac}</Text>
                  </View>
                  <View style={{alignItems: 'flex-end', minWidth: 90}}>
                    <Text style={styles.deviceRssi}>{dev.rssi} dBm</Text>
                    <TouchableOpacity 
                        style={styles.connectBadge}
                        onPress={() => connectToSpecificDevice(dev)}
                        disabled={isConnecting || isConnected}>
                        <Text style={styles.connectBadgeText}>Connect</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              ))
            ) : (
              <Text style={styles.emptyText}>
                {isScanning ? 'Searching for devices...' : 'No devices found yet'}
              </Text>
            )}
          </View>
        </View>

        <View style={styles.buttonContainer}>
          <TouchableOpacity
              style={[styles.button, styles.primaryButton, {marginBottom: 10}]}
              onPress={startDiscovery}
              disabled={isScanning || isConnecting}>
              <Text style={styles.buttonText}>
                {isScanning ? 'Scanning...' : 'Scan for Devices'}
              </Text>
          </TouchableOpacity>

          <TouchableOpacity
              style={[styles.button, {backgroundColor: '#5856D6', marginBottom: 10}]}
              onPress={connectToRing}
              disabled={isConnecting || isConnected}>
              <Text style={styles.buttonText}>
                {isConnecting ? 'Connecting...' : (isConnected ? 'R01 Ring Connected' : 'Auto-Connect Ring')}
              </Text>
          </TouchableOpacity>

          <TouchableOpacity
              style={[styles.button, styles.secondaryButton, {marginBottom: 10}]}
              onPress={getHrvData}
              disabled={!isConnected || isRefreshing}>
              <Text style={styles.buttonText}>
                {isRefreshing ? 'Syncing...' : 'Refresh History Data'}
              </Text>
          </TouchableOpacity>

          <TouchableOpacity
              style={[styles.button, {backgroundColor: '#FF9500', marginBottom: 10}]}
              onPress={() => NativeModules.HRVModule.syncTime()
                .then(() => Alert.alert('Success', 'Time synchronized. Try measuring now.'))
                .catch((e: any) => Alert.alert('Error', e.message))}
              disabled={!isConnected}>
              <Text style={styles.buttonText}>Sync Device Time (Fix Error 4)</Text>
          </TouchableOpacity>

          <View style={{flexDirection: 'row', justifyContent: 'space-between', marginBottom: 10}}>
            <TouchableOpacity
                style={[styles.button, {flex: 0.48, backgroundColor: '#4CD964'}]}
                onPress={() => NativeModules.HRVModule.triggerAllRealData()
                    .then(() => {
                        setPacketCount(0);
                        Alert.alert('Success', 'Sensors reset. Dashboard should start updating.');
                    })
                    .catch((e: any) => Alert.alert('Error', e.message))}
                disabled={!isConnected}>
                <Text style={styles.buttonText}>Start Live</Text>
            </TouchableOpacity>

            <TouchableOpacity
                style={[styles.button, {flex: 0.48, backgroundColor: '#8E8E93'}]}
                onPress={() => {
                    NativeModules.HRVModule.stopLivePolling();
                    setIsLive(false);
                }}
                disabled={!isConnected}>
                <Text style={styles.buttonText}>Stop Live</Text>
            </TouchableOpacity>
          </View>

          <View style={{flexDirection: 'row', justifyContent: 'space-between', marginBottom: 10}}>
            <TouchableOpacity
                style={[styles.button, {flex: 0.48, backgroundColor: '#5856D6'}]}
                onPress={() => NativeModules.HRVModule.startRealTimeMeasure(1776)
                    .then(() => Alert.alert('Success', 'Real-time HRV triggered'))
                    .catch((e: any) => Alert.alert('Error', e.message))}
                disabled={!isConnected}>
                <Text style={[styles.buttonText, {fontSize: 14}]}>Start Live ECG</Text>
            </TouchableOpacity>

            <TouchableOpacity
                style={[styles.button, {flex: 0.48, backgroundColor: '#AF52DE'}]}
                onPress={() => NativeModules.HRVModule.startRealTimeMeasure(1540)
                    .then(() => Alert.alert('Success', 'Real-time PPG triggered'))
                    .catch((e: any) => Alert.alert('Error', e.message))}
                disabled={!isConnected}>
                <Text style={[styles.buttonText, {fontSize: 14}]}>Start Live PPG</Text>
            </TouchableOpacity>
          </View>

          <TouchableOpacity
              style={[styles.button, {backgroundColor: '#FF3B30'}]}
              onPress={disconnectFromRing}>
              <Text style={styles.buttonText}>Disconnect Device</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F2F2F7',
  },
  header: {
    padding: 24,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E5E5EA',
    alignItems: 'center',
  },
  title: {
    fontSize: 28,
    fontWeight: '700',
    color: '#000000',
    marginBottom: 4,
  },
  subtitle: {
    fontSize: 16,
    color: '#8E8E93',
  },
  contentScroll: {
    flex: 1,
  },
  contentContainer: {
    padding: 20,
    paddingBottom: 40,
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 24,
    marginBottom: 20,
    shadowColor: '#000',
    shadowOffset: {
      width: 0,
      height: 2,
    },
    shadowOpacity: 0.1,
    shadowRadius: 8,
    elevation: 4,
    alignItems: 'center',
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: '600',
    color: '#8E8E93',
    marginBottom: 12,
  },
  statusText: {
    fontSize: 20,
    fontWeight: '600',
  },
  hrvValue: {
    fontSize: 48,
    fontWeight: 'bold',
    color: '#000000',
  },
  unitText: {
    fontSize: 16,
    fontWeight: '500',
    color: '#8E8E93',
    marginTop: 4,
  },
  buttonContainer: {
    marginTop: 10,
    marginBottom: 20,
  },
  button: {
    borderRadius: 12,
    paddingVertical: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryButton: {
    backgroundColor: '#007AFF',
  },
  secondaryButton: {
    backgroundColor: '#34C759',
  },
  buttonText: {
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '600',
  },
  deviceItem: {
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#F2F2F7',
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  deviceName: {
    fontSize: 16,
    fontWeight: '600',
    color: '#000000',
  },
  deviceMac: {
    fontSize: 12,
    color: '#8E8E93',
  },
  deviceRssi: {
    fontSize: 14,
    color: '#007AFF',
    fontWeight: '500',
  },
  emptyText: {
    textAlign: 'center',
    color: '#8E8E93',
    marginTop: 20,
  },
  connectBadge: {
    backgroundColor: '#007AFF',
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 8,
    marginTop: 4,
  },
  connectBadgeText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
});

export default App;
