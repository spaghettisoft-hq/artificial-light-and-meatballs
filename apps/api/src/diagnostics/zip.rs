//! The smallest ZIP that every system opens: each file as it is, one after the other, and a list of them.

use std::io;

use time::OffsetDateTime;

const LOCAL: u32 = 0x0403_4b50;
const CENTRAL: u32 = 0x0201_4b50;
const END: u32 = 0x0605_4b50;
/// What a reader has to know: files, and no compression.
const VERSION: u16 = 20;

/// Packs these files, in this order. Names are plain ASCII with `/` between folders.
pub(super) fn pack(files: &[(String, Vec<u8>)], at: OffsetDateTime) -> io::Result<Vec<u8>> {
    let (mut zip, mut list) = (Vec::new(), Vec::new());
    for (name, bytes) in files {
        let place = size(zip.len())?;
        let about = about(name, bytes, at)?;
        zip.extend(LOCAL.to_le_bytes());
        zip.extend(&about);
        zip.extend(name.as_bytes());
        zip.extend(bytes);

        list.extend(CENTRAL.to_le_bytes());
        list.extend(VERSION.to_le_bytes());
        list.extend(&about);
        // No comment, on the first disk, and nothing to say about the file or its rights.
        list.extend([0; 10]);
        list.extend(place.to_le_bytes());
        list.extend(name.as_bytes());
    }
    let (place, length) = (size(zip.len())?, size(list.len())?);
    let count = short(files.len())?;
    zip.extend(list);
    zip.extend(END.to_le_bytes());
    zip.extend([0; 4]);
    zip.extend(count.to_le_bytes());
    zip.extend(count.to_le_bytes());
    zip.extend(length.to_le_bytes());
    zip.extend(place.to_le_bytes());
    zip.extend([0; 2]);
    Ok(zip)
}

/// What is the same beside the file and in the list.
fn about(name: &str, bytes: &[u8], at: OffsetDateTime) -> io::Result<Vec<u8>> {
    let mut about = Vec::with_capacity(26);
    about.extend(VERSION.to_le_bytes());
    // No flags, and stored as it is.
    about.extend([0; 4]);
    let (hour, minute, second) = at.to_hms();
    let time = u16::from(hour) << 11 | u16::from(minute) << 5 | u16::from(second / 2);
    let year = u16::try_from((at.year() - 1980).clamp(0, 127)).unwrap_or_default();
    let date = year << 9 | u16::from(u8::from(at.month())) << 5 | u16::from(at.day());
    about.extend(time.to_le_bytes());
    about.extend(date.to_le_bytes());
    about.extend(checksum(bytes).to_le_bytes());
    let length = size(bytes.len())?;
    about.extend(length.to_le_bytes());
    about.extend(length.to_le_bytes());
    about.extend(short(name.len())?.to_le_bytes());
    about.extend([0; 2]);
    Ok(about)
}

fn size(length: usize) -> io::Result<u32> {
    u32::try_from(length).map_err(io::Error::other)
}

fn short(length: usize) -> io::Result<u16> {
    u16::try_from(length).map_err(io::Error::other)
}

/// CRC-32 as ZIP has it. It isn't quick, and there are two megabytes at the most.
fn checksum(bytes: &[u8]) -> u32 {
    !bytes.iter().fold(u32::MAX, |sum, byte| {
        (0..8).fold(sum ^ u32::from(*byte), |sum, _| {
            sum >> 1 ^ if sum & 1 == 1 { 0xedb8_8320 } else { 0 }
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_is_laid_out_as_every_reader_expects() {
        // The one everybody checks theirs with.
        assert_eq!(checksum(b"123456789"), 0xcbf4_3926);
        let at = OffsetDateTime::UNIX_EPOCH + time::Duration::days(20_811);
        let files = [
            ("a.txt".to_owned(), b"one".to_vec()),
            ("logs/b".to_owned(), Vec::new()),
        ];
        let zip = pack(&files, at).unwrap();
        // Each has 30 bytes and its name before it, and 46 and its name in the list. The end has 22.
        let place = 30 + 5 + 3 + 30 + 6;
        assert_eq!(zip.len(), place + 46 + 5 + 46 + 6 + 22);
        let mut end = END.to_le_bytes().to_vec();
        end.extend([0, 0, 0, 0, 2, 0, 2, 0]);
        end.extend([103, 0, 0, 0]);
        end.extend(u32::try_from(place).unwrap().to_le_bytes());
        end.extend([0, 0]);
        assert_eq!(zip[zip.len() - 22..], end);
        assert_eq!(zip[place..place + 4], CENTRAL.to_le_bytes());
        // Where the second one begins.
        assert_eq!(zip[place + 51 + 42..place + 51 + 46], [38, 0, 0, 0]);
    }
}
