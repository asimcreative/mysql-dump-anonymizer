// Small, fixed word lists for fake names. Picks are derived from an HMAC of
// the original value, so the same input always maps to the same fake name.

export const NAMES = {
  pk: {
    first: [
      'Ahmed', 'Ali', 'Hassan', 'Hussain', 'Usman', 'Bilal', 'Hamza', 'Saad', 'Zain', 'Fahad',
      'Imran', 'Kashif', 'Faisal', 'Danish', 'Waqas', 'Asad', 'Junaid', 'Talha', 'Omer', 'Shahzaib',
      'Haris', 'Arslan', 'Noman', 'Adeel', 'Rizwan', 'Salman', 'Tariq', 'Umair', 'Yasir', 'Zubair',
      'Ayesha', 'Fatima', 'Zainab', 'Maryam', 'Hira', 'Sana', 'Amna', 'Iqra', 'Mahnoor', 'Areeba',
      'Sadia', 'Rabia', 'Nimra', 'Kiran', 'Saba', 'Mehwish', 'Anum', 'Bushra', 'Laiba', 'Hafsa',
      'Khadija', 'Sidra', 'Komal', 'Aiman', 'Noor', 'Rida', 'Alina', 'Huma', 'Farah', 'Javeria',
    ],
    last: [
      'Khan', 'Ahmed', 'Ali', 'Malik', 'Butt', 'Sheikh', 'Qureshi', 'Chaudhry', 'Raza', 'Hussain',
      'Siddiqui', 'Mirza', 'Awan', 'Abbasi', 'Baig', 'Javed', 'Iqbal', 'Aslam', 'Rana', 'Shah',
      'Hashmi', 'Rehman', 'Akhtar', 'Anwar', 'Bhatti', 'Cheema', 'Gill', 'Jamil', 'Khalid', 'Mughal',
      'Nawaz', 'Niazi', 'Paracha', 'Rasheed', 'Saleem', 'Shafiq', 'Tahir', 'Yousaf', 'Zafar', 'Zaidi',
    ],
  },
  en: {
    first: [
      'James', 'Mary', 'John', 'Patricia', 'Robert', 'Jennifer', 'Michael', 'Linda', 'David', 'Elizabeth',
      'William', 'Barbara', 'Richard', 'Susan', 'Joseph', 'Jessica', 'Thomas', 'Sarah', 'Charles', 'Karen',
      'Daniel', 'Lisa', 'Matthew', 'Nancy', 'Anthony', 'Betty', 'Mark', 'Sandra', 'Paul', 'Ashley',
      'Steven', 'Emily', 'Andrew', 'Donna', 'Joshua', 'Michelle', 'Kevin', 'Carol', 'Brian', 'Amanda',
      'George', 'Melissa', 'Edward', 'Deborah', 'Ryan', 'Laura', 'Jacob', 'Rebecca', 'Gary', 'Sharon',
    ],
    last: [
      'Smith', 'Johnson', 'Williams', 'Brown', 'Jones', 'Garcia', 'Miller', 'Davis', 'Rodriguez', 'Martinez',
      'Hernandez', 'Lopez', 'Wilson', 'Anderson', 'Thomas', 'Taylor', 'Moore', 'Jackson', 'Martin', 'Lee',
      'Thompson', 'White', 'Harris', 'Clark', 'Lewis', 'Robinson', 'Walker', 'Young', 'Allen', 'King',
      'Wright', 'Scott', 'Green', 'Baker', 'Adams', 'Nelson', 'Hill', 'Campbell', 'Mitchell', 'Roberts',
    ],
  },
};

export const LOCALES = Object.keys(NAMES);

// First digit of a CNIC is the province/region code.
export const CNIC_REGIONS = ['1', '2', '3', '4', '5', '6', '7'];

// Mobile network prefixes after "03": 0 Jazz, 1 Zong, 2 Warid/Jazz, 3 Ufone, 4 Telenor.
export const PK_MOBILE_NETWORKS = ['0', '1', '2', '3', '4'];
