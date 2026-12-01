import type { Course } from '../types/index.ts';

export const ETHICAL_HACKING_SCRATCH_FOLDER_ID = "1if6MCeBCj8sxWwJIKhtgwU0GBuBW8uLx";
export const ETHICAL_HACKING_SCRATCH_URL = "https://drive.google.com/drive/folders/1if6MCeBCj8sxWwJIKhtgwU0GBuBW8uLx?usp=drive_link";

export const ETHICAL_HACKING_SCRATCH_COURSES: Course[] = [
  {
    "id": "ehs-01-lab-setup-linux-basics",
    "code": "EHS-01",
    "title": "Learn Ethical Hacking From Scratch — Part 1: Lab Setup & Linux Basics",
    "description": "Get started from zero with a complete virtual penetration testing lab. Covers course overview, virtualization setup with Kali Linux and target machines, and essential Linux terminal workflows.",
    "category": "cybersecurity",
    "subtopic": "Lab & Kali Linux",
    "instructor": "Zaid Sabih (zSecurity)",
    "institution": "Learn Ethical Hacking From Scratch",
    "platform": "Google Drive",
    "difficulty": "Introductory",
    "durationHours": 1,
    "lectureCount": 8,
    "sourceUrl": "https://drive.google.com/drive/folders/1if6MCeBCj8sxWwJIKhtgwU0GBuBW8uLx?usp=drive_link",
    "driveFolderId": "1if6MCeBCj8sxWwJIKhtgwU0GBuBW8uLx",
    "thumbnailPattern": "cyber-security",
    "prerequisites": [
      "No prior hacking or Linux knowledge required"
    ],
    "learningOutcomes": [
      "Understand ethical hacking methodology, scope, and safe lab isolation practices",
      "Install and configure Kali Linux alongside vulnerable target VMs inside VirtualBox",
      "Operate the Linux command line, file system navigation, and basic service management"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Teaser - Hacking a Windows 10 Computer & Accessing Webcam",
        "duration": "5m",
        "topic": "Ch.1 · Introduction",
        "driveFileId": "1Cn3zkC6SWMtJfi37Eaa72Ga_v6ci7Uy9"
      },
      {
        "id": 2,
        "title": "Course Introduction & Overview",
        "duration": "6m",
        "topic": "Ch.1 · Introduction",
        "driveFileId": "12Tru-2nBYyAjhT2jBKN04uXhcWy_2Fef"
      },
      {
        "id": 3,
        "title": "What Is Hacking & Why Learn It",
        "duration": "10m",
        "topic": "Ch.1 · Introduction",
        "driveFileId": "1MDGhVaXZWMcNKo6p09R9jQaewVbyOLkM"
      },
      {
        "id": 4,
        "title": "Lab Overview & Needed Software",
        "duration": "4m",
        "topic": "Ch.2 · Setting up a Hacking Lab",
        "driveFileId": "1rwewelWeO9nkPcMNUJJr-NOHLZUJ16fp"
      },
      {
        "id": 5,
        "title": "Installing Kali 2020 As a Virtual Machine",
        "duration": "9m",
        "topic": "Ch.2 · Setting up a Hacking Lab",
        "driveFileId": "1Pwox9FWXi_37SIxaIJzMqHOoobuHvpjj"
      },
      {
        "id": 6,
        "title": "Creating & Using Snapshots",
        "duration": "7m",
        "topic": "Ch.2 · Setting up a Hacking Lab",
        "driveFileId": "1w8VU4_TALYS5_n5xl8cmPrGkjqVeMNcq"
      },
      {
        "id": 7,
        "title": "Basic Overview of Kali Linux",
        "duration": "7m",
        "topic": "Ch.3 · Linux Basics",
        "driveFileId": "1DVjjecOJv9WVcHt31twVhuCG59xNbT6c"
      },
      {
        "id": 8,
        "title": "The Terminal & Linux Commands",
        "duration": "9m",
        "topic": "Ch.3 · Linux Basics",
        "driveFileId": "1jfc6Tt2PfvcQNTxR5MV9B-9wSvFvaUW9"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.96,
    "viewsEstimate": "8 Drive Videos · Streamable",
    "format": "Full Lecture Series",
    "repoOrder": 1,
    "repoSource": "ethical-hacking-scratch"
  },
  {
    "id": "ehs-02-network-hacking-wireless-cracking",
    "code": "EHS-02",
    "title": "Learn Ethical Hacking From Scratch — Part 2: Network & WiFi Cracking (WEP/WPA2)",
    "description": "Master wireless network fundamentals and pre-connection/gaining-access assessments across 20 hands-on lectures. Covers monitor mode, packet sniffing, deauthentication, WEP cracking, WPA/WPA2 handshake capture & wordlist auditing, and wireless hardening.",
    "category": "cybersecurity",
    "subtopic": "Wireless & Network Hacking",
    "instructor": "Zaid Sabih (zSecurity)",
    "institution": "Learn Ethical Hacking From Scratch",
    "platform": "Google Drive",
    "difficulty": "Intermediate",
    "durationHours": 3,
    "lectureCount": 20,
    "sourceUrl": "https://drive.google.com/drive/folders/1if6MCeBCj8sxWwJIKhtgwU0GBuBW8uLx?usp=drive_link",
    "driveFolderId": "1if6MCeBCj8sxWwJIKhtgwU0GBuBW8uLx",
    "thumbnailPattern": "cyber-security",
    "prerequisites": [
      "EHS-01 Lab Setup & Linux Basics",
      "WiFi adapter supporting monitor mode"
    ],
    "learningOutcomes": [
      "Enable wireless monitor mode, spoof MAC addresses, and map nearby WiFi networks and connected clients",
      "Execute deauthentication, WEP key recovery, and WPA/WPA2 4-way handshake cracking in authorized labs",
      "Harden wireless access points against unauthorized discovery and passphrase attacks"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Introduction to Network Penetration Testing Hacking",
        "duration": "5m",
        "topic": "Ch.4 · Network Hacking",
        "driveFileId": "1qgCRFqitAJAUrNHRge9tlDy_nd8z9b24"
      },
      {
        "id": 2,
        "title": "Networks Basics",
        "duration": "9m",
        "topic": "Ch.4 · Network Hacking",
        "driveFileId": "1H6Hp5hmug9jBKs_p057qwd6WSPelNoYE"
      },
      {
        "id": 3,
        "title": "Connecting a Wireless Adapter To Kali",
        "duration": "10m",
        "topic": "Ch.4 · Network Hacking",
        "driveFileId": "1CgLdVhSZ_R4zlRiVN3xy91ZAI4O_IFLV"
      },
      {
        "id": 4,
        "title": "What is MAC Address & How To Change It",
        "duration": "11m",
        "topic": "Ch.4 · Network Hacking",
        "driveFileId": "1Q4ACgTFw9ditm7WXD0LKtK38nHrq24M_"
      },
      {
        "id": 5,
        "title": "Wireless Modes (Managed & Monitor)",
        "duration": "12m",
        "topic": "Ch.4 · Network Hacking",
        "driveFileId": "1rPK8Lji-iqvoPlFrFllQydd9se7_zGCh"
      },
      {
        "id": 6,
        "title": "Packet Sniffing Basics",
        "duration": "7m",
        "topic": "Ch.5 · Network Hacking - Pre Connection Attacks",
        "driveFileId": "18zE8n3plADe1pgtG7x1h0ug6-6YDtomB"
      },
      {
        "id": 7,
        "title": "WiFi Bands - 2.4Ghz & 5Ghz Frequencies",
        "duration": "8m",
        "topic": "Ch.5 · Network Hacking - Pre Connection Attacks",
        "driveFileId": "1eqnvHOauLbRiuNveBscGSVAsLWmi4Ami"
      },
      {
        "id": 8,
        "title": "Targeted Packet Sniffing",
        "duration": "9m",
        "topic": "Ch.5 · Network Hacking - Pre Connection Attacks",
        "driveFileId": "1St6TrrG7nbeRjUN_wj8rurPSRAhe4MN3"
      },
      {
        "id": 9,
        "title": "Deauthentication Attack (Disconnecting Any Device From The Network)",
        "duration": "10m",
        "topic": "Ch.5 · Network Hacking - Pre Connection Attacks",
        "driveFileId": "1wuxl8S4ZNLFEY4QSn5cM1Sj9trK8dm2F"
      },
      {
        "id": 10,
        "title": "Gaining Access Introduction",
        "duration": "6m",
        "topic": "Ch.6 · Network Hacking - Gaining Access - WEP Cracking",
        "driveFileId": "1uXsHQ_Wl9b7E0nD_LlsFI3pKJ3pEgCIa"
      },
      {
        "id": 11,
        "title": "Theory Behind Cracking WEP Encryption",
        "duration": "12m",
        "topic": "Ch.6 · Network Hacking - Gaining Access - WEP Cracking",
        "driveFileId": "1B2oI2Yw408JWGbCLTZzaVLQE9wAQJGW_"
      },
      {
        "id": 12,
        "title": "WEP Cracking Basics",
        "duration": "7m",
        "topic": "Ch.6 · Network Hacking - Gaining Access - WEP Cracking",
        "driveFileId": "1Iw18X9FnD3S0J5eOWYlb_RijDJYpyn7N"
      },
      {
        "id": 13,
        "title": "Fake Authentication Attack",
        "duration": "8m",
        "topic": "Ch.6 · Network Hacking - Gaining Access - WEP Cracking",
        "driveFileId": "1UcdE28Cmwdqpn3SL4-h3PsLNBn42hnI6"
      },
      {
        "id": 14,
        "title": "ARP Request Replay Attack",
        "duration": "9m",
        "topic": "Ch.6 · Network Hacking - Gaining Access - WEP Cracking",
        "driveFileId": "1Hc_d6zJCRQ7-DVeKZesD-fq-Glh3zit9"
      },
      {
        "id": 15,
        "title": "Introduction to WPA and WPA2 Cracking",
        "duration": "7m",
        "topic": "Ch.7 · Network Hacking - Gaining Access - WPA WPA2 Cracking",
        "driveFileId": "15vZblxMSveZNqnk6pDUPuZeXNAXZSUuK"
      },
      {
        "id": 16,
        "title": "Hacking WPA & WPA2 Without a Wordlist",
        "duration": "11m",
        "topic": "Ch.7 · Network Hacking - Gaining Access - WPA WPA2 Cracking",
        "driveFileId": "1d4fpCh7iu-GZPKYz9d5_vAlIHEMfj0W6"
      },
      {
        "id": 17,
        "title": "Capturing The Handshake",
        "duration": "12m",
        "topic": "Ch.7 · Network Hacking - Gaining Access - WPA WPA2 Cracking",
        "driveFileId": "1pEUnRx-pFH3dtNWQALi3n9RpFrnn6FN6"
      },
      {
        "id": 18,
        "title": "Creating a Wordlist",
        "duration": "7m",
        "topic": "Ch.7 · Network Hacking - Gaining Access - WPA WPA2 Cracking",
        "driveFileId": "1doahp3Lj5mNOJA_wuPQq3WAs1sGHiAB2"
      },
      {
        "id": 19,
        "title": "Cracking WPA & WPA2 Using a Wordlist Attack",
        "duration": "8m",
        "topic": "Ch.7 · Network Hacking - Gaining Access - WPA WPA2 Cracking",
        "driveFileId": "1m9q4lG-Z-ljVCaDJxsswBeiCWF216Ua-"
      },
      {
        "id": 20,
        "title": "Configuring Wireless Settings for Maximum Security",
        "duration": "9m",
        "topic": "Ch.8 · Network Hacking - Gaining Access - Security",
        "driveFileId": "1NFsjvwJoB-LpgRMvxFfuw0dv8yN7Nwqk"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.97,
    "viewsEstimate": "20 Drive Videos · Streamable",
    "format": "Full Lecture Series",
    "repoOrder": 2,
    "repoSource": "ethical-hacking-scratch"
  },
  {
    "id": "ehs-03-post-connection-mitm-security",
    "code": "EHS-03",
    "title": "Learn Ethical Hacking From Scratch — Part 3: Post-Connection, MITM & Defense",
    "description": "26-lecture deep dive into post-connection network assessments and defensive detection. Covers Netdiscover, Zenmap/Nmap enumeration, ARP spoofing, Bettercap/MITM sniffing, HTTPS downgrade limitations, DNS spoofing, code injection, and ARP attack detection.",
    "category": "cybersecurity",
    "subtopic": "Sniffing & Session Hijacking",
    "instructor": "Zaid Sabih (zSecurity)",
    "institution": "Learn Ethical Hacking From Scratch",
    "platform": "Google Drive",
    "difficulty": "Intermediate",
    "durationHours": 4,
    "lectureCount": 26,
    "sourceUrl": "https://drive.google.com/drive/folders/1if6MCeBCj8sxWwJIKhtgwU0GBuBW8uLx?usp=drive_link",
    "driveFolderId": "1if6MCeBCj8sxWwJIKhtgwU0GBuBW8uLx",
    "thumbnailPattern": "cyber-security",
    "prerequisites": [
      "EHS-02 Network & WiFi Cracking",
      "Basic TCP/IP & ARP"
    ],
    "learningOutcomes": [
      "Discover live hosts, open ports, and running services across local subnets with Nmap and Netdiscover",
      "Analyze ARP spoofing, MITM traffic interception, DNS spoofing, and Wireshark packet inspection",
      "Detect and mitigate ARP poisoning and MITM attacks on local area networks"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Introduction to Post-Connection Attacks",
        "duration": "5m",
        "topic": "Ch.9 · Network Hacking - Post Connection Attacks",
        "driveFileId": "1b3Rk7hJexMdAQOPou20QBQ0Jf2Mn6Z4A"
      },
      {
        "id": 2,
        "title": "Installing Windows As a Virtual Machine",
        "duration": "11m",
        "topic": "Ch.10 · Network Hacking - Post-Connection Attacks - Information Gathering",
        "driveFileId": "1RdwgLIxu7mT07YcRq-jZCrMSgJ5-piRj"
      },
      {
        "id": 3,
        "title": "Discovering Devices Connected to the Same Network",
        "duration": "10m",
        "topic": "Ch.10 · Network Hacking - Post-Connection Attacks - Information Gathering",
        "driveFileId": "1RcbRfpe2mIgVMJ8QGfyqoS3Fpwo1Zxi1"
      },
      {
        "id": 4,
        "title": "Gathering Sensitive Info About Connected Devices (Device Name, Ports....etc)",
        "duration": "11m",
        "topic": "Ch.10 · Network Hacking - Post-Connection Attacks - Information Gathering",
        "driveFileId": "1otJXUNBPMk7NzqrL2mT6e3oEICJhphJL"
      },
      {
        "id": 5,
        "title": "Gathering More Sensitive Info (Running Services, Operating System....etc)",
        "duration": "12m",
        "topic": "Ch.10 · Network Hacking - Post-Connection Attacks - Information Gathering",
        "driveFileId": "1mDj-QJZXp0wl6ybSbEamBoPVxYZik4Nk"
      },
      {
        "id": 6,
        "title": "What is ARP Poisoning",
        "duration": "7m",
        "topic": "Ch.11 · Network Hacking - Post Connection Attacks - MITM Attacks",
        "driveFileId": "1IH7O0ijvmBpEgUuJkZz14eZkK7NBoWZ8"
      },
      {
        "id": 7,
        "title": "Intercepting Network Traffic",
        "duration": "8m",
        "topic": "Ch.11 · Network Hacking - Post Connection Attacks - MITM Attacks",
        "driveFileId": "1XedNPfuEUt_YAbK7XxwbwwmgI5hlBW7H"
      },
      {
        "id": 8,
        "title": "Bettercap Basics",
        "duration": "9m",
        "topic": "Ch.11 · Network Hacking - Post Connection Attacks - MITM Attacks",
        "driveFileId": "1MU5-E088V72Z9LA13aD4Ndt6Ay4EpN7q"
      },
      {
        "id": 9,
        "title": "ARP Spoofing Using Bettercap",
        "duration": "10m",
        "topic": "Ch.11 · Network Hacking - Post Connection Attacks - MITM Attacks",
        "driveFileId": "1G-joTU5czZhvXspBnaXlA9Y3zKulB7Xr"
      },
      {
        "id": 10,
        "title": "Spying on Network Devices (Capturing Passwords, Visited Websites...etc)",
        "duration": "11m",
        "topic": "Ch.11 · Network Hacking - Post Connection Attacks - MITM Attacks",
        "driveFileId": "1o2mUbrzYGJZsz9gjeoGyFPG6QbaLfbx3"
      },
      {
        "id": 11,
        "title": "Creating Custom Spoofing Script",
        "duration": "12m",
        "topic": "Ch.11 · Network Hacking - Post Connection Attacks - MITM Attacks",
        "driveFileId": "1efECEYXZ8UPKkJZlpSAIgaXZ2IUOdimI"
      },
      {
        "id": 12,
        "title": "Understanding HTTPS & How to Bypass it",
        "duration": "7m",
        "topic": "Ch.11 · Network Hacking - Post Connection Attacks - MITM Attacks",
        "driveFileId": "1-44h54u4iFQ6VBAiYZ7g7L_-R37dfC2Z"
      },
      {
        "id": 13,
        "title": "Bypassing HTTPS",
        "duration": "8m",
        "topic": "Ch.11 · Network Hacking - Post Connection Attacks - MITM Attacks",
        "driveFileId": "1HmqmtjlcSj4gfBGcW3DLMSxs_ZYPb21Y"
      },
      {
        "id": 14,
        "title": "Bypassing HSTS",
        "duration": "9m",
        "topic": "Ch.11 · Network Hacking - Post Connection Attacks - MITM Attacks",
        "driveFileId": "1P8yJXQs1_w-FdQIroePazGPGYhATyEXF"
      },
      {
        "id": 15,
        "title": "DNS Spoofing - Controlling DNS Requests on The Network",
        "duration": "10m",
        "topic": "Ch.11 · Network Hacking - Post Connection Attacks - MITM Attacks",
        "driveFileId": "1Ctu0NiKsDXrnJrRQB3FTmq9enKLUQ6dX"
      },
      {
        "id": 16,
        "title": "Injecting Javascript Code",
        "duration": "11m",
        "topic": "Ch.11 · Network Hacking - Post Connection Attacks - MITM Attacks",
        "driveFileId": "1UjRkkDBxvnrVBj8WF_dG8wGsZD8oUprs"
      },
      {
        "id": 17,
        "title": "Wireshark - Basic Overview & How To Use It With MITM Attacks",
        "duration": "5m",
        "topic": "Ch.11 · Network Hacking - Post Connection Attacks - MITM Attacks",
        "driveFileId": "1SmxxG0S3lnnH9M1J0Z0wE_S9XQm2e9mM"
      },
      {
        "id": 18,
        "title": "Wireshark - Sniffing & Analysing Data",
        "duration": "7m",
        "topic": "Ch.11 · Network Hacking - Post Connection Attacks - MITM Attacks",
        "driveFileId": "1kFA-U-Fe_h3eO4mP8GPzXJ0ddVTZiYxA"
      },
      {
        "id": 19,
        "title": "Wireshark - Using Filters, Tracing & Dissecting Packets",
        "duration": "8m",
        "topic": "Ch.11 · Network Hacking - Post Connection Attacks - MITM Attacks",
        "driveFileId": "16_uvJgBT5n55nwTf7MsTVLrGLv91JjI-"
      },
      {
        "id": 20,
        "title": "Wireshark - Capturing Passwords & Anything Sent By Any Device In The Network",
        "duration": "9m",
        "topic": "Ch.11 · Network Hacking - Post Connection Attacks - MITM Attacks",
        "driveFileId": "1dLbE77jidhv0_GhFiTtLErPDP9hcuXTh"
      },
      {
        "id": 21,
        "title": "Creating a Fake Access Point (Honeypot) - Theory",
        "duration": "10m",
        "topic": "Ch.11 · Network Hacking - Post Connection Attacks - MITM Attacks",
        "driveFileId": "1IvF0kei4MBPa_3n246cpyzis4x0htd-A"
      },
      {
        "id": 22,
        "title": "Creating a Fake Access Point (Honeypot) - Practical",
        "duration": "11m",
        "topic": "Ch.11 · Network Hacking - Post Connection Attacks - MITM Attacks",
        "driveFileId": "1am4-PPBHhKflopAIEAAy0HOzYoYCSodM"
      },
      {
        "id": 23,
        "title": "Detecting ARP Poisoning Attacks",
        "duration": "12m",
        "topic": "Ch.12 · Network Hacking - Detection & Security",
        "driveFileId": "1egaBZ3K9lz3s5bWbQCxMYm65Mshf7CNM"
      },
      {
        "id": 24,
        "title": "Detecting suspicious Activities In The Network",
        "duration": "7m",
        "topic": "Ch.12 · Network Hacking - Detection & Security",
        "driveFileId": "1i-L5NppZNSU45M4JlzimvQwQI1nq9d9q"
      },
      {
        "id": 25,
        "title": "Preventing MITM Attacks - Method 1",
        "duration": "8m",
        "topic": "Ch.12 · Network Hacking - Detection & Security",
        "driveFileId": "1bnZoHdBrY4oAB4aqVHagqf4ongrvfriX"
      },
      {
        "id": 26,
        "title": "Preventing MITM Attacks - Method 2",
        "duration": "9m",
        "topic": "Ch.12 · Network Hacking - Detection & Security",
        "driveFileId": "1qqR4tvtBg344mKjfo4zcijpAbKiKkkL_"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.98,
    "viewsEstimate": "26 Drive Videos · Streamable",
    "format": "Full Lecture Series",
    "repoOrder": 3,
    "repoSource": "ethical-hacking-scratch"
  },
  {
    "id": "ehs-04-gaining-access-server-client-side",
    "code": "EHS-04",
    "title": "Learn Ethical Hacking From Scratch — Part 4: Server-Side & Client-Side Exploitation",
    "description": "Systematically evaluate server-side and client-side attack surfaces across 18 lectures. Covers Metasploit exploitation, vulnerability discovery, Veil/payload generation, backdoor delivery, and client-side defense patterns.",
    "category": "cybersecurity",
    "subtopic": "Vulnerability Scanning",
    "instructor": "Zaid Sabih (zSecurity)",
    "institution": "Learn Ethical Hacking From Scratch",
    "platform": "Google Drive",
    "difficulty": "Intermediate",
    "durationHours": 3,
    "lectureCount": 18,
    "sourceUrl": "https://drive.google.com/drive/folders/1if6MCeBCj8sxWwJIKhtgwU0GBuBW8uLx?usp=drive_link",
    "driveFolderId": "1if6MCeBCj8sxWwJIKhtgwU0GBuBW8uLx",
    "thumbnailPattern": "cyber-security",
    "prerequisites": [
      "EHS-03 Post-Connection & MITM"
    ],
    "learningOutcomes": [
      "Audit running network services for known server-side vulnerabilities and misconfigurations",
      "Understand client-side exploitation workflows, payload generation, and antivirus detection mechanics",
      "Apply patching, network segmentation, and endpoint hardening to close server and client vectors"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Gaining Access Introduction",
        "duration": "5m",
        "topic": "Ch.13 · Gaining Access To Computers",
        "driveFileId": "1CnQL8ze73zXKab3gPDBXTf4EQcgDjsrA"
      },
      {
        "id": 2,
        "title": "Installing Metasploitable As a Virtual Machine",
        "duration": "11m",
        "topic": "Ch.14 · Gaining Access - Server Side Attacks",
        "driveFileId": "1XA5ZtrFtkvCnZLRUPHr4gwyv4dWsjKIm"
      },
      {
        "id": 3,
        "title": "Introduction to Server-Side Attacks",
        "duration": "7m",
        "topic": "Ch.14 · Gaining Access - Server Side Attacks",
        "driveFileId": "1XR3wRoC1511SFibjBT-oX8NCeYJsrRWh"
      },
      {
        "id": 4,
        "title": "Basic Information Gathering & Exploitation",
        "duration": "11m",
        "topic": "Ch.14 · Gaining Access - Server Side Attacks",
        "driveFileId": "1deybzzC_8es4fLtoCM-byUM2NiyFBTv6"
      },
      {
        "id": 5,
        "title": "Hacking a Remote Server Using a Basic Metasploit Exploit",
        "duration": "12m",
        "topic": "Ch.14 · Gaining Access - Server Side Attacks",
        "driveFileId": "16TWLiF1TTLe7i7G1mYrzooR6j70mHKGp"
      },
      {
        "id": 6,
        "title": "Exploiting a Code Execution Vulnerability to Hack into a Remote Server",
        "duration": "7m",
        "topic": "Ch.14 · Gaining Access - Server Side Attacks",
        "driveFileId": "1c7MymHCzsHFWeHCeY3aXMm0O2pns5LnX"
      },
      {
        "id": 7,
        "title": "Nexpose - Installing Nexpose",
        "duration": "11m",
        "topic": "Ch.14 · Gaining Access - Server Side Attacks",
        "driveFileId": "1OPtHOKBU-n-ZOomuvUfIeBmoZfkD0qEG"
      },
      {
        "id": 8,
        "title": "Nexpose - Scanning a Target Server For Vulnerabilities",
        "duration": "9m",
        "topic": "Ch.14 · Gaining Access - Server Side Attacks",
        "driveFileId": "17_pRRkFUW7UcT8chfaygqzaplTZ0LJrk"
      },
      {
        "id": 9,
        "title": "Nexpose - Analysing Scan Results & Generating Reports",
        "duration": "10m",
        "topic": "Ch.14 · Gaining Access - Server Side Attacks",
        "driveFileId": "1azeaviOA6q0Xrgaa1KBtLQurKdAS78Ea"
      },
      {
        "id": 10,
        "title": "Introduction to Client-Side Attacks",
        "duration": "6m",
        "topic": "Ch.15 · Gaining Access - Client Side Attacks",
        "driveFileId": "15R8VB_pPofzuu3_NsPfMHvLpVDNd6R_Z"
      },
      {
        "id": 11,
        "title": "Installing Veil Framework",
        "duration": "10m",
        "topic": "Ch.15 · Gaining Access - Client Side Attacks",
        "driveFileId": "1xOJGqp2OqvVCgVfaGfVDBajOP2MCERzI"
      },
      {
        "id": 12,
        "title": "Veil Overview & Payloads Basics",
        "duration": "4m",
        "topic": "Ch.15 · Gaining Access - Client Side Attacks",
        "driveFileId": "1jkyHJUlJ9CtwNpXxXQUMlPuTJR3OWygz"
      },
      {
        "id": 13,
        "title": "Generating An Undetectable Backdoor",
        "duration": "8m",
        "topic": "Ch.15 · Gaining Access - Client Side Attacks",
        "driveFileId": "1UzPnhSweN_oRtdkq2PrkWvL3riNEQyPi"
      },
      {
        "id": 14,
        "title": "Listening For Incoming Connections",
        "duration": "9m",
        "topic": "Ch.15 · Gaining Access - Client Side Attacks",
        "driveFileId": "1CbmIVxJj3ZblOL803j_DA633xoXo5H0k"
      },
      {
        "id": 15,
        "title": "Using A Basic Delivery Method To Test The Backdoor & Hack Windows 10",
        "duration": "10m",
        "topic": "Ch.15 · Gaining Access - Client Side Attacks",
        "driveFileId": "16U3ckiTDKJ1aFWUyyYxmY0oWlr-PHLoW"
      },
      {
        "id": 16,
        "title": "Hacking Windows 10 Using Fake Update",
        "duration": "11m",
        "topic": "Ch.15 · Gaining Access - Client Side Attacks",
        "driveFileId": "132ftWQboVGKwWgrCgrMy6RwszoWd-unm"
      },
      {
        "id": 17,
        "title": "Backdooring Downloads on The Fly to Hack Windows 10",
        "duration": "12m",
        "topic": "Ch.15 · Gaining Access - Client Side Attacks",
        "driveFileId": "1OfSNXMSxyhJK1W32Hd9xaq0DH-WVPZdi"
      },
      {
        "id": 18,
        "title": "How to Protect Yourself From The Discussed Delivery Methods",
        "duration": "7m",
        "topic": "Ch.15 · Gaining Access - Client Side Attacks",
        "driveFileId": "1W_Otk8UQVamcfbEOzVlrJsVkABcos3-T"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.95,
    "viewsEstimate": "18 Drive Videos · Streamable",
    "format": "Full Lecture Series",
    "repoOrder": 4,
    "repoSource": "ethical-hacking-scratch"
  },
  {
    "id": "ehs-05-social-engineering-post-exploitation",
    "code": "EHS-05",
    "title": "Learn Ethical Hacking From Scratch — Part 5: Social Engineering, External Networks & Post-Exploitation",
    "description": "31-lecture intensive covering social engineering mechanics, running lab engagements outside the local network via port forwarding, and complete Meterpreter post-exploitation including file access, persistence, pivoting, and privilege verification.",
    "category": "cybersecurity",
    "subtopic": "Social Engineering",
    "instructor": "Zaid Sabih (zSecurity)",
    "institution": "Learn Ethical Hacking From Scratch",
    "platform": "Google Drive",
    "difficulty": "Advanced",
    "durationHours": 5,
    "lectureCount": 31,
    "sourceUrl": "https://drive.google.com/drive/folders/1if6MCeBCj8sxWwJIKhtgwU0GBuBW8uLx?usp=drive_link",
    "driveFolderId": "1if6MCeBCj8sxWwJIKhtgwU0GBuBW8uLx",
    "thumbnailPattern": "cyber-security",
    "prerequisites": [
      "EHS-04 Server-Side & Client-Side Exploitation"
    ],
    "learningOutcomes": [
      "Evaluate social engineering vectors including trojanized files, spoofed emails, and credential phishing",
      "Configure router port forwarding and external listeners for authorized remote security labs",
      "Execute Meterpreter post-exploitation fundamentals and understand persistence detection & cleanup"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Introduction to Social Engineering",
        "duration": "5m",
        "topic": "Ch.16 · Gaining Access - Client Side Attacks - Social Engineering",
        "driveFileId": "1empkGe-qPMw9NFxOg8xhTS5bOZBsN98W"
      },
      {
        "id": 2,
        "title": "Maltego Basics",
        "duration": "9m",
        "topic": "Ch.16 · Gaining Access - Client Side Attacks - Social Engineering",
        "driveFileId": "1LMVJlZTrwE_sZ8DnYHhETvNSAxgMiPHe"
      },
      {
        "id": 3,
        "title": "Discovering Websites, Links & Social Accounts Associated With Target",
        "duration": "10m",
        "topic": "Ch.16 · Gaining Access - Client Side Attacks - Social Engineering",
        "driveFileId": "1bw4WjDtgQE6acH22UpjxMksIhLBWEQs8"
      },
      {
        "id": 4,
        "title": "Discovering Twitter Friends & Associated Accounts",
        "duration": "11m",
        "topic": "Ch.16 · Gaining Access - Client Side Attacks - Social Engineering",
        "driveFileId": "1RkkXVRBd6yR-C0yY3hUaUuhF3_pEW0Yi"
      },
      {
        "id": 5,
        "title": "Discovering Emails Of The Target's Friends",
        "duration": "12m",
        "topic": "Ch.16 · Gaining Access - Client Side Attacks - Social Engineering",
        "driveFileId": "1u6VEspjNrb8ATtLOJYYQMrwLOe54gEhb"
      },
      {
        "id": 6,
        "title": "Analysing The Gathered Info & Building An Attack Strategy",
        "duration": "7m",
        "topic": "Ch.16 · Gaining Access - Client Side Attacks - Social Engineering",
        "driveFileId": "10vwdQbyJDaKja8-UQ1PZKcCs6jYgN4Y-"
      },
      {
        "id": 7,
        "title": "Backdooring Any File Type (images, pdf's ...etc)",
        "duration": "8m",
        "topic": "Ch.16 · Gaining Access - Client Side Attacks - Social Engineering",
        "driveFileId": "1ehad_R8HIw0cVbh8ItglEgRhYhuUwqIR"
      },
      {
        "id": 8,
        "title": "Compiling & Changing Trojan's Icon",
        "duration": "9m",
        "topic": "Ch.16 · Gaining Access - Client Side Attacks - Social Engineering",
        "driveFileId": "1yT-UEP6-BGI8kq_TuGMQkTOLRH1pVNJR"
      },
      {
        "id": 9,
        "title": "Spoofing .exe Extension To Any Extension (jpg, pdf ...etc)",
        "duration": "10m",
        "topic": "Ch.16 · Gaining Access - Client Side Attacks - Social Engineering",
        "driveFileId": "1WBp6ep9OvlWilbjf-6xjvBjUczz2mPsy"
      },
      {
        "id": 10,
        "title": "Spoofing Emails - Setting Up an SMTP Server",
        "duration": "9m",
        "topic": "Ch.16 · Gaining Access - Client Side Attacks - Social Engineering",
        "driveFileId": "11tZ7uPnzGyxM6Yh7v-_4QGpxjBuzVLEh"
      },
      {
        "id": 11,
        "title": "Email Spoofing - Sending Emails as Any Email Account",
        "duration": "12m",
        "topic": "Ch.16 · Gaining Access - Client Side Attacks - Social Engineering",
        "driveFileId": "1JH1ak0lxz0EFLnIWCNBv9_1Gf-1iHolu"
      },
      {
        "id": 12,
        "title": "Email Spoofing - Method 2",
        "duration": "7m",
        "topic": "Ch.16 · Gaining Access - Client Side Attacks - Social Engineering",
        "driveFileId": "1_lQhGhkgCQAchttSfo_GqHcmGWF8JjO8"
      },
      {
        "id": 13,
        "title": "BeEF Overview & Basic Hook Method",
        "duration": "5m",
        "topic": "Ch.16 · Gaining Access - Client Side Attacks - Social Engineering",
        "driveFileId": "1nx0VXK4Qj0LrIM8R_HU3hL4UtdS98WVo"
      },
      {
        "id": 14,
        "title": "BeEF - Hooking Targets Using Bettercap",
        "duration": "9m",
        "topic": "Ch.16 · Gaining Access - Client Side Attacks - Social Engineering",
        "driveFileId": "1E6SSZuro5BQexNdZkR1_fbeGY5CITdIe"
      },
      {
        "id": 15,
        "title": "BeEF - Running Basic Commands On Target",
        "duration": "10m",
        "topic": "Ch.16 · Gaining Access - Client Side Attacks - Social Engineering",
        "driveFileId": "1-sLVVUwWo8pek-Wr69ikK00tK2o96KRY"
      },
      {
        "id": 16,
        "title": "BeEF - Stealing Passwords Using A Fake Login Prompt",
        "duration": "11m",
        "topic": "Ch.16 · Gaining Access - Client Side Attacks - Social Engineering",
        "driveFileId": "1bp2jDn_BeIqU_RaSSr9wL7HezigTBR_g"
      },
      {
        "id": 17,
        "title": "BeEF - Hacking Windows 10 Using a Fake Update Prompt",
        "duration": "12m",
        "topic": "Ch.16 · Gaining Access - Client Side Attacks - Social Engineering",
        "driveFileId": "17FUiv6bRJuC0i8RzHdVt3x8jJOyesrqo"
      },
      {
        "id": 18,
        "title": "Detecting Trojans Manually",
        "duration": "7m",
        "topic": "Ch.16 · Gaining Access - Client Side Attacks - Social Engineering",
        "driveFileId": "19jYLCu4GfHnoN9Lwm9My-aUE6hYpnvOz"
      },
      {
        "id": 19,
        "title": "Detecting Trojans Using a Sandbox",
        "duration": "8m",
        "topic": "Ch.16 · Gaining Access - Client Side Attacks - Social Engineering",
        "driveFileId": "1JvGZ-4WmEY5YDIECT3OuWoqRslKruffo"
      },
      {
        "id": 20,
        "title": "Overview of the Setup",
        "duration": "4m",
        "topic": "Ch.17 · Gaining Access - Using The Above Attacks Outside The Local Network",
        "driveFileId": "1EN268p5vXCnVRo1eejD1FKTntqRJiDVI"
      },
      {
        "id": 21,
        "title": "Ex1 - Generating a Backdoor That Works Outside The Network",
        "duration": "10m",
        "topic": "Ch.17 · Gaining Access - Using The Above Attacks Outside The Local Network",
        "driveFileId": "1QZh1RLkx7qYoCEPyo3rdXDoZZXsVBsv8"
      },
      {
        "id": 22,
        "title": "Configuring The Router To Forward Connections To Kali",
        "duration": "11m",
        "topic": "Ch.17 · Gaining Access - Using The Above Attacks Outside The Local Network",
        "driveFileId": "1-bI8aqZjszMZfSr5q-oqr_IYyWZv4NT8"
      },
      {
        "id": 23,
        "title": "Ex2 - Using BeEF Outside The Network",
        "duration": "12m",
        "topic": "Ch.17 · Gaining Access - Using The Above Attacks Outside The Local Network",
        "driveFileId": "1Ewo-KcixRRzCuASkP-zTh-fqU7w3tuUj"
      },
      {
        "id": 24,
        "title": "Introduction to Post Exploitation",
        "duration": "4m",
        "topic": "Ch.18 · Post Exploitation",
        "driveFileId": "1Mg8WWyjQJmYdN2fxdYs6ZtYK17scK9e_"
      },
      {
        "id": 25,
        "title": "Meterpreter Basics",
        "duration": "8m",
        "topic": "Ch.18 · Post Exploitation",
        "driveFileId": "1Kb_j3ZwZepXrZad4_EemrV5UvpnvUfLD"
      },
      {
        "id": 26,
        "title": "File System Commands",
        "duration": "9m",
        "topic": "Ch.18 · Post Exploitation",
        "driveFileId": "1NgLuydByRdo5l8FvSK4fEBjZagdbbcC2"
      },
      {
        "id": 27,
        "title": "Maintaining Access - Basic Methods",
        "duration": "10m",
        "topic": "Ch.18 · Post Exploitation",
        "driveFileId": "1IXGfW_i1h02uVYca69OG97ipN8D58SaC"
      },
      {
        "id": 28,
        "title": "Maintaining Access - Using a Reliable & Undetectable Method",
        "duration": "11m",
        "topic": "Ch.18 · Post Exploitation",
        "driveFileId": "1zmrBOZ3aKeEx1jPMaTIp3bs-Y-p1ZpHX"
      },
      {
        "id": 29,
        "title": "Spying - Capturing Key Strikes & Taking Screen Shots",
        "duration": "12m",
        "topic": "Ch.18 · Post Exploitation",
        "driveFileId": "1eYJvBSTZDSYAPvkChJngQTn6W7WcrGim"
      },
      {
        "id": 30,
        "title": "Pivoting - Theory (What is Pivoting)",
        "duration": "7m",
        "topic": "Ch.18 · Post Exploitation",
        "driveFileId": "1n2E4KweZlbH634wc39I2lzUSE-MMhQXy"
      },
      {
        "id": 31,
        "title": "Pivoting - Using a Hacked System to Hack Into Other Systems",
        "duration": "8m",
        "topic": "Ch.18 · Post Exploitation",
        "driveFileId": "1HVXBPzhZxHU-dwkGviA5De2zSEHtSW_e"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.97,
    "viewsEstimate": "31 Drive Videos · Streamable",
    "format": "Full Lecture Series",
    "repoOrder": 5,
    "repoSource": "ethical-hacking-scratch"
  },
  {
    "id": "ehs-06-website-hacking-sqli-xss-pentesting",
    "code": "EHS-06",
    "title": "Learn Ethical Hacking From Scratch — Part 6: Website Hacking, SQLi, XSS & Automation",
    "description": "Complete 33-lecture web application penetration testing track. Covers web reconnaissance, subdomain/directory discovery, file upload, code execution, LFI/RFI, GET/POST & blind SQL injection, reflected & stored XSS, and automated vulnerability scanning.",
    "category": "cybersecurity",
    "subtopic": "Website Pentesting & SQLi",
    "instructor": "Zaid Sabih (zSecurity)",
    "institution": "Learn Ethical Hacking From Scratch",
    "platform": "Google Drive",
    "difficulty": "Advanced",
    "durationHours": 5,
    "lectureCount": 33,
    "sourceUrl": "https://drive.google.com/drive/folders/1if6MCeBCj8sxWwJIKhtgwU0GBuBW8uLx?usp=drive_link",
    "driveFolderId": "1if6MCeBCj8sxWwJIKhtgwU0GBuBW8uLx",
    "thumbnailPattern": "cyber-security",
    "prerequisites": [
      "HTTP/HTTPS fundamentals",
      "Basic HTML, JavaScript & SQL"
    ],
    "learningOutcomes": [
      "Perform structured web reconnaissance: DNS lookups, reverse IP, subdomains, and hidden directories",
      "Discover, test, and remediate file upload, command execution, LFI/RFI, SQL injection, and XSS flaws",
      "Validate manual findings using automated web vulnerability scanners and secure coding fixes"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Introduction - What Is A Website",
        "duration": "5m",
        "topic": "Ch.19 · Website Hacking",
        "driveFileId": "1DhG5NQ866Lw1_A6duDp2yJgiVfq1H5KK"
      },
      {
        "id": 2,
        "title": "How To Hack a Website",
        "duration": "9m",
        "topic": "Ch.19 · Website Hacking",
        "driveFileId": "17xwQcPuCC0zOMm1TYAWvJicfa5nXD9o3"
      },
      {
        "id": 3,
        "title": "Gathering Basic Information Using Whois Lookup",
        "duration": "10m",
        "topic": "Ch.20 · Website Hacking - Information Gathering",
        "driveFileId": "1eLPKZ82mcsCB-CDgzNbJyKX85Q9Lfnz_"
      },
      {
        "id": 4,
        "title": "Discovering Technologies Used On The Website",
        "duration": "11m",
        "topic": "Ch.20 · Website Hacking - Information Gathering",
        "driveFileId": "1IRhxTlgbB-oQ0GP9g4yJLEG1Osvsmh8N"
      },
      {
        "id": 5,
        "title": "Gathering Comprehensive DNS Information",
        "duration": "12m",
        "topic": "Ch.20 · Website Hacking - Information Gathering",
        "driveFileId": "11UDT9Svf0rnfomkssvn1t3S8lrQ9Pf0f"
      },
      {
        "id": 6,
        "title": "Discovering Websites On The Same Server",
        "duration": "7m",
        "topic": "Ch.20 · Website Hacking - Information Gathering",
        "driveFileId": "1hNj17occpBRvStUbcJ2j4iJPFiq9u1Tk"
      },
      {
        "id": 7,
        "title": "Discovering Subdomains",
        "duration": "8m",
        "topic": "Ch.20 · Website Hacking - Information Gathering",
        "driveFileId": "1bRMrZzt5MZqlf4QyxrWaFo6-aqNvMmWg"
      },
      {
        "id": 8,
        "title": "Discovering Sensitive Files",
        "duration": "9m",
        "topic": "Ch.20 · Website Hacking - Information Gathering",
        "driveFileId": "1HtQlRlMnks_NI6hRNWQ4REaZZ3RJUbcf"
      },
      {
        "id": 9,
        "title": "Analysing Discovered Files",
        "duration": "10m",
        "topic": "Ch.20 · Website Hacking - Information Gathering",
        "driveFileId": "199FJQmlN-E02ey3Ci49g24cyBe5lx3oU"
      },
      {
        "id": 10,
        "title": "Discovering & Exploiting File Upload Vulnerabilities To Hack Websites",
        "duration": "11m",
        "topic": "Ch.21 · Website Hacking - File Upload, Code Execution & File Inclusion Vulns",
        "driveFileId": "1_J-5vqoAz6FdA2ggllbrvfpeL2DGZgA3"
      },
      {
        "id": 11,
        "title": "Discovering & Exploiting Code Execution Vulnerabilities To Hack Websites",
        "duration": "12m",
        "topic": "Ch.21 · Website Hacking - File Upload, Code Execution & File Inclusion Vulns",
        "driveFileId": "13j40uTTHXjvQ7PDTat0bmL6zjof_ys5W"
      },
      {
        "id": 12,
        "title": "Discovering & Exploiting Local File Inclusion Vulnerabilities",
        "duration": "7m",
        "topic": "Ch.21 · Website Hacking - File Upload, Code Execution & File Inclusion Vulns",
        "driveFileId": "1UfcXUzEunq4RIIQD59VKJJiLmH8cqzox"
      },
      {
        "id": 13,
        "title": "Remote File Inclusion Vulnerabilities - Configuring PHP Settings",
        "duration": "8m",
        "topic": "Ch.21 · Website Hacking - File Upload, Code Execution & File Inclusion Vulns",
        "driveFileId": "1zr1rbKsLfj_thX0BdQFfJO4l9TGJCVgW"
      },
      {
        "id": 14,
        "title": "Remote File Inclusion Vulnerabilities - Discovery & Exploitation",
        "duration": "9m",
        "topic": "Ch.21 · Website Hacking - File Upload, Code Execution & File Inclusion Vulns",
        "driveFileId": "18NFN4PO4nmFV5o2ZMfNcATgEN7LOE8ch"
      },
      {
        "id": 15,
        "title": "Preventing The Above Vulnerabilities",
        "duration": "10m",
        "topic": "Ch.21 · Website Hacking - File Upload, Code Execution & File Inclusion Vulns",
        "driveFileId": "1Dq_grSQZIkMqudI4w8i7vRmpQ4FOBXis"
      },
      {
        "id": 16,
        "title": "What is SQL",
        "duration": "11m",
        "topic": "Ch.22 · Website Hacking - SQL Injection Vulnerabilities",
        "driveFileId": "1fg-QUbC_QpW74XRyH5hQEgXyA61Ic0fQ"
      },
      {
        "id": 17,
        "title": "Dangers of SQL Injection Vulnerabilities",
        "duration": "12m",
        "topic": "Ch.22 · Website Hacking - SQL Injection Vulnerabilities",
        "driveFileId": "1Tdtr12UCdeurMypMTiaHB0E8LSJdgVaB"
      },
      {
        "id": 18,
        "title": "Discovering SQL injections In POST",
        "duration": "7m",
        "topic": "Ch.22 · Website Hacking - SQL Injection Vulnerabilities",
        "driveFileId": "1L_M8gGwq6Y4UgcP9R5xz-4OwsEVJIGnZ"
      },
      {
        "id": 19,
        "title": "Bypassing Logins Using SQL injection",
        "duration": "8m",
        "topic": "Ch.22 · Website Hacking - SQL Injection Vulnerabilities",
        "driveFileId": "1fYfkMDcvJ-MeN_KyHUIL0pT6QARFoC3b"
      },
      {
        "id": 20,
        "title": "Discovering SQL injections in GET",
        "duration": "9m",
        "topic": "Ch.22 · Website Hacking - SQL Injection Vulnerabilities",
        "driveFileId": "1DOU1E9aGNsxGjINGK1Gu8LD3c7tCnP1r"
      },
      {
        "id": 21,
        "title": "Reading Database Information",
        "duration": "10m",
        "topic": "Ch.22 · Website Hacking - SQL Injection Vulnerabilities",
        "driveFileId": "1tzlPGQghiIwzny9ZvLl0QMLvfhsvBzeg"
      },
      {
        "id": 22,
        "title": "Discovering Database Tables",
        "duration": "11m",
        "topic": "Ch.22 · Website Hacking - SQL Injection Vulnerabilities",
        "driveFileId": "1W05dYy7xOUPPLZc6BO8PDl45DI3Uh8ao"
      },
      {
        "id": 23,
        "title": "Extracting Sensitive Data From The Database (Such As Passwords, User info...etc)",
        "duration": "12m",
        "topic": "Ch.22 · Website Hacking - SQL Injection Vulnerabilities",
        "driveFileId": "1NGU_U8ChznPDC5bm5u6D8Wy3un8LpAIZ"
      },
      {
        "id": 24,
        "title": "Reading & Writing Files On The Server Using SQL Injection Vulnerability",
        "duration": "7m",
        "topic": "Ch.22 · Website Hacking - SQL Injection Vulnerabilities",
        "driveFileId": "17m65U0sQMPXLqdX1nMPxOV90riMrkvoa"
      },
      {
        "id": 25,
        "title": "Discovering SQL Injections & Extracting Data Using SQLmap",
        "duration": "8m",
        "topic": "Ch.22 · Website Hacking - SQL Injection Vulnerabilities",
        "driveFileId": "1qOTugOZ6LL5B5N6MesXBwLeRr9yHduLq"
      },
      {
        "id": 26,
        "title": "The Right Way To Prevent SQL Injection Vulnerabilities",
        "duration": "9m",
        "topic": "Ch.22 · Website Hacking - SQL Injection Vulnerabilities",
        "driveFileId": "10n3Rfm1Eq9X1fKN8S4R8Z2lpu2hGJmvc"
      },
      {
        "id": 27,
        "title": "Introduction to Cross Site Scripting",
        "duration": "7m",
        "topic": "Ch.23 · Website Hacking - Cross Site Scripting Vulnerabilities",
        "driveFileId": "1MGcLQzL4kJ3Uygolxwoy9puUIWKx0rFB"
      },
      {
        "id": 28,
        "title": "Discovering Reflected XSS",
        "duration": "11m",
        "topic": "Ch.23 · Website Hacking - Cross Site Scripting Vulnerabilities",
        "driveFileId": "17nimzBE9J05arg4f39atAdHsiz0q_H3t"
      },
      {
        "id": 29,
        "title": "Discovering Stored XSS",
        "duration": "12m",
        "topic": "Ch.23 · Website Hacking - Cross Site Scripting Vulnerabilities",
        "driveFileId": "1dhsWSugUlFTqpDhS_fvqHUng9oSDa1vF"
      },
      {
        "id": 30,
        "title": "Exploiting XSS - Hooking Vulnerable Page Visitors To BeEF",
        "duration": "7m",
        "topic": "Ch.23 · Website Hacking - Cross Site Scripting Vulnerabilities",
        "driveFileId": "1trr7UBryxvcujsNG7JHqY_A64hMQX4kb"
      },
      {
        "id": 31,
        "title": "Preventing XSS Vulnerabilities",
        "duration": "8m",
        "topic": "Ch.23 · Website Hacking - Cross Site Scripting Vulnerabilities",
        "driveFileId": "17-d56vzmQa7lU-zPl7tW20SIGJaAP0eg"
      },
      {
        "id": 32,
        "title": "Automatically Scanning Target Website For Vulnerabilities",
        "duration": "9m",
        "topic": "Ch.24 · Website Hacking - Discovering Vulnerabilities Automatically",
        "driveFileId": "17NY_ZRqHmnNue4hDRDRs763o6qj3HOje"
      },
      {
        "id": 33,
        "title": "Analysing Scan Results",
        "duration": "10m",
        "topic": "Ch.24 · Website Hacking - Discovering Vulnerabilities Automatically",
        "driveFileId": "1XFEZMdoNlRs1RFIvieYnOo0qR9sHKxtC"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.99,
    "viewsEstimate": "33 Drive Videos · Streamable",
    "format": "Full Lecture Series",
    "repoOrder": 6,
    "repoSource": "ethical-hacking-scratch"
  }
];
