// Background service worker for LinkedIn Lead Extractor

// Handle messages from content script and popup
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'LEAD_EXTRACTED') {
    // Store lead data - check for duplicates
    chrome.storage.local.get(['leads'], (result) => {
      const leads = result.leads || [];
      const key = message.data.linkedinUrl || message.data.name;
      
      // Check if this lead already exists
      const exists = leads.some(lead => 
        (lead.linkedinUrl && lead.linkedinUrl === message.data.linkedinUrl) ||
        (lead.name && lead.name === message.data.name && !message.data.linkedinUrl)
      );
      
      if (!exists) {
        leads.push(message.data);
        chrome.storage.local.set({ leads });
      }
    });
  }
  
  sendResponse({ status: 'received' });
  return true;
});

