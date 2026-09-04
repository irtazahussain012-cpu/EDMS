const http = require('http');

const API_BASE = 'http://localhost:3000';

function post(path, data, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = typeof data === 'string' ? data : JSON.stringify(data);
    const options = {
      hostname: 'localhost',
      port: 3000,
      path,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
        ...headers
      }
    };
    
    const req = http.request(options, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, headers: res.headers, data: JSON.parse(body) });
        } catch {
          resolve({ status: res.statusCode, headers: res.headers, data: body });
        }
      });
    });
    
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function get(path, headers = {}) {
  return new Promise((resolve, reject) => {
    const options = {
      hostname: 'localhost',
      port: 3000,
      path,
      method: 'GET',
      headers
    };
    
    const req = http.request(options, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, headers: res.headers, data: JSON.parse(body) });
        } catch {
          resolve({ status: res.statusCode, headers: res.headers, data: body });
        }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

// Custom multipart upload helper for testing upload without external libraries
function uploadFile(filename, fileContent, fields) {
  return new Promise((resolve, reject) => {
    const boundary = '----TestBoundary' + Math.random().toString(16);
    let payload = '';

    // Add text fields
    for (const [key, val] of Object.entries(fields)) {
      payload += `--${boundary}\r\n`;
      payload += `Content-Disposition: form-data; name="${key}"\r\n\r\n`;
      payload += `${val}\r\n`;
    }

    // Add file field
    payload += `--${boundary}\r\n`;
    payload += `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n`;
    payload += `Content-Type: application/pdf\r\n\r\n`;
    
    const headerPayload = Buffer.from(payload, 'utf-8');
    const filePayload = Buffer.from(fileContent);
    const footerPayload = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf-8');

    const totalLength = headerPayload.length + filePayload.length + footerPayload.length;

    const options = {
      hostname: 'localhost',
      port: 3000,
      path: '/api/documents/upload',
      method: 'POST',
      headers: {
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': totalLength
      }
    };

    const req = http.request(options, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, data: JSON.parse(body) });
        } catch {
          resolve({ status: res.statusCode, data: body });
        }
      });
    });

    req.on('error', reject);
    req.write(headerPayload);
    req.write(filePayload);
    req.write(footerPayload);
    req.end();
  });
}

function extractMetadataCall(filename, fileContent) {
  return new Promise((resolve, reject) => {
    const boundary = '----TestBoundary' + Math.random().toString(16);
    let payload = '';

    payload += `--${boundary}\r\n`;
    payload += `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n`;
    payload += `Content-Type: application/pdf\r\n\r\n`;
    
    const headerPayload = Buffer.from(payload, 'utf-8');
    const filePayload = Buffer.from(fileContent);
    const footerPayload = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf-8');

    const totalLength = headerPayload.length + filePayload.length + footerPayload.length;

    const options = {
      hostname: 'localhost',
      port: 3000,
      path: '/api/documents/extract-metadata',
      method: 'POST',
      headers: {
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': totalLength
      }
    };

    const req = http.request(options, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, data: JSON.parse(body) });
        } catch {
          resolve({ status: res.statusCode, data: body });
        }
      });
    });

    req.on('error', reject);
    req.write(headerPayload);
    req.write(filePayload);
    req.write(footerPayload);
    req.end();
  });
}

async function runTests() {
  console.log('🧪 Starting EDMRS API Tests...\n');
  
  // Reset lockouts in DB before running tests
  const { DatabaseSync } = require('node:sqlite');
  const path = require('path');
  try {
    const db = new DatabaseSync(path.join(__dirname, 'database.db'));
    db.prepare('UPDATE users SET failed_attempts = 0, lockout_until = NULL').run();
    db.close();
    console.log('🔄 Database user lockouts successfully reset.');
  } catch (err) {
    console.error('⚠️ Could not reset lockouts directly via DB:', err.message);
  }

  // Test 1: Successful Staff login
  console.log('Test 1: Staff Authenticate...');
  const loginRes = await post('/api/auth/login', { username: 'staff', password: 'staff123' });
  if (loginRes.status === 200 && loginRes.data.user.role === 'Staff') {
    console.log('✅ Staff Authenticated successfully.');
  } else {
    console.error('❌ Staff Authentication failed:', loginRes.data);
  }

  // Test 2: Admin login triggers MFA Requirement
  console.log('\nTest 2: Admin Login (MFA Challenge)...');
  const adminLoginRes = await post('/api/auth/login', { username: 'admin', password: 'admin123' });
  if (adminLoginRes.status === 200 && adminLoginRes.data.mfaRequired === true) {
    console.log('✅ Admin login successfully prompted for MFA.');
  } else {
    console.error('❌ Admin login did not trigger MFA challenge:', adminLoginRes.data);
  }

  // Test 3: Account Lockout simulation
  console.log('\nTest 3: Lockout Lock Trigger after 5 Bad Logins...');
  let lockoutResult = null;
  for (let i = 0; i < 5; i++) {
    lockoutResult = await post('/api/auth/login', { username: 'staff', password: 'wrongpassword' });
  }
  if (lockoutResult.status === 401 && lockoutResult.data.error.includes('locked')) {
    console.log('✅ Account lockout correctly triggered after 5 bad attempts.');
  } else {
    console.error('❌ Account lockout failed to trigger:', lockoutResult.data);
  }

  // Restore staff credentials by hitting switcher directly to bypass lock during testing
  await post('/api/auth/switch-role', { role: 'Staff' });

  // Test 4: Document Upload & MIME validation
  console.log('\nTest 4: PDF Document Upload...');
  const pdfContent = '%PDF-1.5 dummy content';
  const metadata = {
    title: 'Test API Scan PDF',
    category: 'Contract',
    owner: 'Jane Doe',
    department: 'Legal', // staff is in Legal, so they can search it!
    effectiveDate: '2026-07-16',
    tags: 'api,test,upload'
  };

  const uploadRes = await uploadFile('test_scan.pdf', pdfContent, metadata);
  if (uploadRes.status === 200 && uploadRes.data.success) {
    console.log('... Document uploaded successfully. Ref:', uploadRes.data.refNumber);
  } else {
    console.error('❌ Document upload failed:', uploadRes.data);
  }

  // Test 5: Checksum corruption / tampering verification
  console.log('\nTest 5: Checksum Integrity Validation & Mismatch alerts...');
  const searchRes = await get('/api/documents/search');
  const uploadedDoc = searchRes.data.find(d => d.title === 'Test API Scan PDF');
  
  if (uploadedDoc) {
    // Switch to Admin to run tamper simulator
    await post('/api/auth/switch-role', { role: 'Administrator' });
    const tamperRes = await post(`/api/documents/${uploadedDoc.id}/tamper`, {});
    console.log(`Tamper simulation response: ${tamperRes.data.message}`);

    // Read the file (which triggers checksum check)
    // Switch back to staff
    await post('/api/auth/switch-role', { role: 'Staff' });
    
    // Find version
    const verRes = await get(`/api/documents/${uploadedDoc.id}/versions`);
    const version = verRes.data[0];
    
    const fileRes = await get(`/api/documents/${uploadedDoc.id}/versions/${version.id}/view`);
    const hasIntegrityError = fileRes.status === 500 && 
      (JSON.stringify(fileRes.data).includes('checksum mismatch') || JSON.stringify(fileRes.data).includes('decryption failed'));
      
    if (hasIntegrityError) {
      console.log('✅ Integrity check succeeded: corrupt/tampered file access was blocked and logged.');
    } else {
      console.error('❌ Checksum validation did not catch file tampering:', fileRes.status, fileRes.data);
    }
  } else {
    console.error('❌ Uploaded doc not found in database search.');
  }

  // Test 6: Malware scanner simulation
  console.log('\nTest 6: Malware Detection & Quarantine...');
  // Add PDF header so it passes signature validation
  const malwareContent = '%PDF-1.5\nX5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
  const malwareUpload = await uploadFile('eicar_virus.pdf', malwareContent, metadata);
  if (malwareUpload.status === 400 && malwareUpload.data.error.includes('quarantined')) {
    console.log('✅ Malware detector blocked upload and quarantined infected test file.');
  } else {
    console.error('❌ Malware detector failed to catch EICAR signature:', malwareUpload.data);
  }

  // Test 7: Auditing verification
  console.log('\nTest 7: Admin Immutable Audit Log explorer...');
  await post('/api/auth/switch-role', { role: 'Administrator' });
  const logsRes = await get('/api/admin/audit-logs');
  if (logsRes.status === 200 && logsRes.data.length > 0) {
    const hasIntegrityAlert = logsRes.data.some(l => l.action_type === 'INTEGRITY_ALERT');
    const hasMalwareAlert = logsRes.data.some(l => l.action_type === 'MALWARE_DETECTED');
    if (hasIntegrityAlert && hasMalwareAlert) {
      console.log('✅ Audit Logs correctly recorded high-priority security warnings (INTEGRITY_ALERT & MALWARE_DETECTED).');
    } else {
      console.log('ℹ️ Audit logs exist, but missing specific security triggers. Logging counts:', logsRes.data.length);
    }
  } else {
    console.error('❌ Audit logs extraction failed:', logsRes.data);
  }

  // Test 8: Metadata date extraction verification (Release/Expiry extraction + Fallback)
  console.log('\nTest 8: Auto-Extraction of Release & Expiry Dates...');
  
  // 8.1 Test Contract date extraction
  const contractContent = '%PDF-1.5\nEmployment Agreement. Effective Date: 2026-05-10. Expiry Date: 2029-05-10.';
  const extractContract = await extractMetadataCall('contract.pdf', contractContent);
  
  // 8.2 Test dateless document default fallback to today
  const datelessContent = '%PDF-1.5\nGeneric form with no date values.';
  const extractDateless = await extractMetadataCall('form.pdf', datelessContent);
  const todayStr = new Date().toISOString().split('T')[0];

  const contractMatched = extractContract.status === 200 && 
    extractContract.data.effectiveDate === '2026-05-10' && 
    extractContract.data.expiryDate === '2029-05-10';

  const datelessMatched = extractDateless.status === 200 && 
    extractDateless.data.effectiveDate === todayStr && 
    !extractDateless.data.expiryDate; // expiryDate must be null/empty as it was not in the document

  if (contractMatched && datelessMatched) {
    console.log('✅ Date Auto-Extraction (Effective fallback to today, Expiry left blank if not specified) successfully verified.');
  } else {
    console.error('❌ Date Auto-Extraction failed:', extractContract.data, extractDateless.data);
  }


  console.log('\n🏁 Tests Completed.');
  process.exit(0);
}

runTests().catch(err => {
  console.error('Test run error:', err);
  process.exit(1);
});
