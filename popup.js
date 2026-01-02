let isScraping = false;
let extractedLeads = [];
let logEntries = [];
const MAX_LOG_ENTRIES = 100; // Keep last 100 log entries

// Sync leads from storage
async function syncLeads() {
  try {
    const result = await chrome.storage.local.get(['leads']);
    if (result.leads && Array.isArray(result.leads)) {
      extractedLeads = result.leads;
      updateUI();
      return extractedLeads.length;
    } else {
      extractedLeads = [];
      updateUI();
      return 0;
    }
  } catch (error) {
    console.error('Error syncing leads:', error);
    addLog('error', `Sync failed: ${error.message}`);
    return 0;
  }
}

// Load saved data on popup open
document.addEventListener('DOMContentLoaded', async () => {
  // Always sync on open to get latest data
  await syncLeads();
  
  const result = await chrome.storage.local.get(['isScraping', 'pageDelay']);
  if (result.isScraping) {
    isScraping = true;
    updateScrapingState();
  }
  if (result.pageDelay) {
    const pageDelayInput = document.getElementById('pageDelay');
    if (pageDelayInput) {
      pageDelayInput.value = Math.round(result.pageDelay / 1000);
    }
  }

  // Load logs from storage
  loadLogs();
  updateLogDisplay(); // Initial display
  
  // Clear log button
  const clearLogBtn = document.getElementById('clearLogBtn');
  if (clearLogBtn) {
    clearLogBtn.addEventListener('click', () => {
      logEntries = [];
      updateLogDisplay();
      saveLogs();
    });
  }

  // Listen for messages from content script
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === 'LEAD_EXTRACTED') {
      // Check if lead already exists (avoid duplicates)
      const exists = extractedLeads.some(lead => 
        (lead.linkedinUrl && lead.linkedinUrl === message.data.linkedinUrl) ||
        (lead.name && lead.name === message.data.name && !message.data.linkedinUrl)
      );
      
      if (!exists) {
        extractedLeads.push(message.data);
        addLog('success', `Lead extracted: ${message.data.name || 'Unknown'}`);
        updateUI();
        saveLeads();
      }
    } else if (message.type === 'SCRAPING_STARTED') {
      isScraping = true;
      updateScrapingState();
      addLog('info', 'Scraping started');
      if (message.message) {
        const progressText = document.getElementById('progressText');
        if (progressText) {
          progressText.textContent = message.message;
        }
      }
    } else if (message.type === 'SCRAPING_RESUMED') {
      isScraping = true;
      updateScrapingState();
      addLog('info', message.message || 'Scraping resumed after page refresh');
      if (message.message) {
        const progressText = document.getElementById('progressText');
        if (progressText) {
          progressText.textContent = message.message;
        }
      }
    } else if (message.type === 'SCRAPING_STOPPED') {
      isScraping = false;
      updateScrapingState();
      addLog('warning', 'Scraping stopped');
    } else if (message.type === 'UPDATE_COUNT') {
      updateUI();
    } else if (message.type === 'PAGE_CHANGING') {
      addLog('info', message.message || 'Moving to next page...');
      const progressText = document.getElementById('progressText');
      if (progressText) {
        progressText.textContent = message.message || 'Processing...';
      }
    } else if (message.type === 'LOG') {
      addLog(message.level || 'info', message.message, message.data);
    }
  });
  
  // Periodically check scraping state and sync leads in case page refreshed or popup was closed
  setInterval(async () => {
    const result = await chrome.storage.local.get(['isScraping', 'leads']);
    
    // Check scraping state
    if (result.isScraping !== isScraping) {
      isScraping = result.isScraping;
      updateScrapingState();
    }
    
    // Sync leads if count differs (means new leads were added while popup was closed)
    if (result.leads && Array.isArray(result.leads)) {
      if (result.leads.length !== extractedLeads.length) {
        extractedLeads = result.leads;
        updateUI();
        addLog('info', `Auto-synced: ${extractedLeads.length} leads (was ${extractedLeads.length - (result.leads.length - extractedLeads.length)})`);
      }
    }
  }, 3000); // Check every 3 seconds
});

document.getElementById('startBtn').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  
  if (!tab.url.includes('linkedin.com')) {
    alert('Please navigate to LinkedIn first!');
    return;
  }

  // Get page delay setting
  const pageDelayInput = document.getElementById('pageDelay');
  const pageDelay = parseInt(pageDelayInput.value) || 5;
  if (pageDelay < 3 || pageDelay > 30) {
    alert('Page delay must be between 3 and 30 seconds');
    return;
  }

  isScraping = true;
  updateScrapingState();
  
  chrome.tabs.sendMessage(tab.id, { 
    action: 'START_SCRAPING',
    pageDelay: pageDelay * 1000 // Convert to milliseconds
  });
  chrome.storage.local.set({ isScraping: true, pageDelay: pageDelay * 1000 });
});

document.getElementById('stopBtn').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  chrome.tabs.sendMessage(tab.id, { action: 'STOP_SCRAPING' });
  
  isScraping = false;
  updateScrapingState();
  chrome.storage.local.set({ isScraping: false });
});

document.getElementById('exportBtn').addEventListener('click', async () => {
  // Always sync before exporting to get latest data
  await syncLeads();
  
  if (extractedLeads.length === 0) {
    alert('No leads to export!');
    return;
  }
  exportToCSV();
});

// Sync button - reload all leads from storage
document.getElementById('syncBtn').addEventListener('click', async () => {
  const syncBtn = document.getElementById('syncBtn');
  const originalText = syncBtn.textContent;
  syncBtn.disabled = true;
  syncBtn.textContent = 'Syncing...';
  
  await syncLeads();
  
  syncBtn.disabled = false;
  syncBtn.textContent = originalText;
  addLog('success', `Synced ${extractedLeads.length} leads from storage`);
});

document.getElementById('clearBtn').addEventListener('click', async () => {
  if (confirm('Are you sure you want to clear all extracted leads?')) {
    extractedLeads = [];
    updateUI();
    saveLeads();
    
    // Clear extracted profile URLs from storage
    await chrome.storage.local.remove(['extractedProfileUrls']);
    
    // Send message to content script to clear its local Set
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab && tab.url && tab.url.includes('linkedin.com')) {
        chrome.tabs.sendMessage(tab.id, { action: 'CLEAR_EXTRACTED_PROFILES' });
      }
    } catch (error) {
      console.error('Error sending clear message:', error);
    }
    
    addLog('info', 'All data cleared. Ready to extract new leads.');
  }
});

function updateScrapingState() {
  const statusEl = document.getElementById('status');
  const startBtn = document.getElementById('startBtn');
  const stopBtn = document.getElementById('stopBtn');
  const progressSection = document.getElementById('progressSection');

  if (isScraping) {
    statusEl.textContent = 'Scraping...';
    statusEl.className = 'status scraping';
    startBtn.disabled = true;
    stopBtn.disabled = false;
    progressSection.style.display = 'block';
  } else {
    statusEl.textContent = 'Ready';
    statusEl.className = 'status idle';
    startBtn.disabled = false;
    stopBtn.disabled = true;
    progressSection.style.display = 'none';
  }
}

function updateUI() {
  const countEl = document.getElementById('count');
  const exportBtn = document.getElementById('exportBtn');
  const dataPreview = document.getElementById('dataPreview');
  const previewList = document.getElementById('previewList');

  countEl.textContent = `${extractedLeads.length} leads extracted`;
  exportBtn.disabled = extractedLeads.length === 0;

  if (extractedLeads.length > 0) {
    dataPreview.style.display = 'block';
    // Show last 5 leads
    const recentLeads = extractedLeads.slice(-5).reverse();
    previewList.innerHTML = recentLeads.map(lead => `
      <div class="preview-item">
        <strong>${lead.name || 'N/A'}</strong>
        ${lead.title || 'N/A'} at ${lead.company || 'N/A'}<br>
        <small>${lead.location || 'N/A'}</small>
      </div>
    `).join('');
  } else {
    dataPreview.style.display = 'none';
  }
}

function saveLeads() {
  chrome.storage.local.set({ leads: extractedLeads });
}

function exportToCSV() {
  if (extractedLeads.length === 0) return;

  // Define CSV headers - simplified to only requested fields
  const headers = [
    'Name',
    'Title',
    'Location',
    'LinkedIn URL',
    'Profile Image URL'
  ];

  // Create CSV content
  let csvContent = headers.join(',') + '\n';

  extractedLeads.forEach(lead => {
    const row = [
      escapeCSV(lead.name || ''),
      escapeCSV(lead.title || ''),
      escapeCSV(lead.location || ''),
      escapeCSV(lead.linkedinUrl || ''),
      escapeCSV(lead.profileImage || '')
    ];
    csvContent += row.join(',') + '\n';
  });

  // Create blob and download
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `linkedin_leads_${new Date().toISOString().split('T')[0]}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

function escapeCSV(str) {
  if (!str) return '';
  // Escape quotes and wrap in quotes if contains comma, quote, or newline
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function addLog(level, message, data = null) {
  const timestamp = new Date().toLocaleTimeString();
  const logEntry = {
    timestamp,
    level,
    message,
    data
  };
  
  logEntries.unshift(logEntry); // Add to beginning
  if (logEntries.length > MAX_LOG_ENTRIES) {
    logEntries = logEntries.slice(0, MAX_LOG_ENTRIES);
  }
  
  updateLogDisplay();
  saveLogs();
}

function updateLogDisplay() {
  const logContainer = document.getElementById('logContainer');
  if (!logContainer) return;
  
  if (logEntries.length === 0) {
    logContainer.innerHTML = '<div class="log-empty">No activity yet. Start scraping to see logs.</div>';
    return;
  }
  
  logContainer.innerHTML = logEntries.map(entry => {
    const dataStr = entry.data ? ` <small>(${JSON.stringify(entry.data)})</small>` : '';
    return `
      <div class="log-entry log-${entry.level}">
        <span class="log-time">${entry.timestamp}</span>
        <span class="log-level">[${entry.level.toUpperCase()}]</span>
        <span class="log-message">${escapeHtml(entry.message)}${dataStr}</span>
      </div>
    `;
  }).join('');
  
  // Auto-scroll to top (newest entries)
  logContainer.scrollTop = 0;
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

async function loadLogs() {
  try {
    const result = await chrome.storage.local.get(['logs']);
    if (result.logs && Array.isArray(result.logs)) {
      logEntries = result.logs.slice(0, MAX_LOG_ENTRIES);
      updateLogDisplay();
    }
  } catch (error) {
    console.error('Error loading logs:', error);
  }
}

function saveLogs() {
  chrome.storage.local.set({ logs: logEntries });
}

